import { formatWorkingSource } from "../../../checks/prettier/fix-provider.js";
import type {
  AnalyzerExecutionSession,
  AnalyzerExecutor,
} from "../../../checks/runner/executor-types.js";
import { createLocalAnalyzerExecutor } from "../../../checks/runner/executor.js";
import { withAnalyzerExecutionSession } from "../../../checks/runner/session.js";
import { retainCleanupFailure } from "../../../checks/runner/cleanup-failure.js";
import type {
  ApplyContext,
  ApplyFixPlanDependencies,
} from "./apply-context.js";
import {
  FixApplyCleanupError,
  FixApplyInterruptedError,
} from "./apply-errors.js";
import { applyFileFixes } from "./apply-file-fixes.js";
import { ApplyFixProgress } from "./apply-progress.js";
import { groupCandidates } from "./file-candidates.js";
import { ProjectFixFormattingOwner } from "./project-formatting.js";
import type { FixResult, PreparedFixPlan } from "../contract/types.js";
import {
  observeWorkingFile,
  writeWorkingFile,
} from "../data/write-working-file.js";

/** Analyzer workers for one apply. A supplied executor stays open. */
class ApplyWorkers {
  cleanupFailure: unknown;
  private readonly executor: AnalyzerExecutor;
  private session: AnalyzerExecutionSession | undefined;

  constructor(private readonly supplied: AnalyzerExecutor | undefined) {
    this.executor = supplied ?? createLocalAnalyzerExecutor();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.session = await this.executor.openSession();
    return withAnalyzerExecutionSession(this.session, work);
  }

  /** False when any worker may still be running. */
  async close(): Promise<boolean> {
    const sessionClosed = await this.settle(() => this.session?.close());
    if (this.supplied !== undefined) return sessionClosed;
    return (await this.settle(() => this.executor.close())) && sessionClosed;
  }

  private async settle(close: () => Promise<void> | undefined) {
    try {
      await close();
      return true;
    } catch (error) {
      this.cleanupFailure ??= error;
      return false;
    }
  }
}

type ApplyCompletion =
  { completed: true; result: FixResult } | { completed: false; error: unknown };

async function applyEveryFile(
  plan: PreparedFixPlan,
  dependencies: ApplyFixPlanDependencies,
  formatting: ProjectFixFormattingOwner,
  progress: ApplyFixProgress,
): Promise<FixResult> {
  dependencies.signal?.throwIfAborted();
  progress.recordSkippedPlan(plan);
  const context: ApplyContext = {
    plan,
    dependencies,
    formatting,
    progress,
    observe: dependencies.observeWorkingFile ?? observeWorkingFile,
    write: (request) =>
      dependencies.writeWorkingFile === undefined
        ? writeWorkingFile(request)
        : dependencies.writeWorkingFile(request),
    format: dependencies.formatWorkingSource ?? formatWorkingSource,
  };
  for (const group of groupCandidates(plan.candidates)) {
    await applyFileFixes(context, group);
  }
  dependencies.signal?.throwIfAborted();
  return progress.result();
}

export async function applyFixPlan(
  plan: PreparedFixPlan,
  dependencies: ApplyFixPlanDependencies = {},
): Promise<FixResult> {
  const { signal } = dependencies;
  signal?.throwIfAborted();
  const workers = new ApplyWorkers(dependencies.executor);
  const formatting = new ProjectFixFormattingOwner();
  const progress = new ApplyFixProgress();
  let completion: ApplyCompletion;
  try {
    const result = await workers.run(() =>
      applyEveryFile(plan, dependencies, formatting, progress),
    );
    completion = { completed: true, result };
  } catch (error) {
    completion = { completed: false, error };
  }
  const formattersClosed = await formatting.closeFormatters();
  const workersClosed = (await workers.close()) && formattersClosed;
  await formatting.cleanupSnapshot(workersClosed);
  const written = completion.completed ? completion.result : undefined;
  // Cancellation can arrive while cleanup is settling. Keep its identity and
  // attach the safe cleanup diagnosis without losing a completed write result.
  if (completion.completed && signal?.aborted)
    completion = { completed: false, error: signal.reason };
  if (formatting.cleanupFailed || !workersClosed) {
    const cleanup = new FixApplyCleanupError(
      formatting.reportablePath(),
      written ?? progress.result(true),
      completion.completed
        ? (formatting.primaryFailure ??
            formatting.cleanupCause ??
            workers.cleanupFailure)
        : completion.error,
    );
    throw completion.completed
      ? cleanup
      : retainCleanupFailure(completion.error, cleanup);
  }
  if (completion.completed) return completion.result;
  if (signal?.aborted && progress.changedAnyFile)
    throw new FixApplyInterruptedError(progress.result(true));
  throw completion.error;
}
