import { applyFixPlan } from "../../fixes/apply-plan.js";
import { createCommandExecutor } from "../../service/command-executor.js";
import {
  writeCommandDiagnostics,
  SNAPSHOT_CLEANUP_WARNING,
} from "../../reports/command-diagnostics.js";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../../checks/results/fix-candidate.js";
import { hasApplicableFixes } from "../../fixes/availability.js";
import { createTemporaryReportStore } from "../../reports/temporary/store.js";

import {
  type FixCommandDependencies,
  type FixCommandOptions,
  summarize,
  type FixRun,
  closeExecutor,
} from "./run.js";
import {
  finishWithoutApplying,
  renderResultDashboard,
  writeFixResult,
} from "./output.js";
import { reportFixFailure } from "./failure.js";
import {
  prepareFixPlan,
  reviewFixPlan,
  promptForFixPlan,
  applyConfirmedPlan,
} from "./plan.js";
import { buildFixPlan } from "../../fixes/build-plan.js";
import { resolveGitRepositoryRoot } from "../../core/git/repository-root.js";
import type { CommandIO } from "../../shared/command/command-io.js";

const DEFAULT_DEPENDENCIES: FixCommandDependencies = {
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  buildFixPlan,
  applyFixPlan,
  async confirm(plan, options) {
    const { runFixPrompt } = await import("./screens/prompt.js");
    return runFixPrompt(plan, options);
  },
  renderResultDashboard,
  store: createTemporaryReportStore(),
};

export function parseFixCheck(value: string): FixableCheckId {
  if (FIXABLE_CHECK_IDS.includes(value as FixableCheckId)) {
    return value as FixableCheckId;
  }
  throw new TypeError("Expected a supported managed fix check selector.");
}

async function runFix(run: FixRun): Promise<0 | 1 | 2> {
  const { options, io } = run;
  options.signal?.throwIfAborted();
  const prepared = await prepareFixPlan(run);
  if (prepared === undefined) return 2;
  const review = await reviewFixPlan(run, prepared);
  const { exitCode } = prepared.publicPlan;
  if (exitCode === 2) {
    await finishWithoutApplying(run, review, 2);
    return 2;
  }

  const applicableFixesAvailable = hasApplicableFixes(prepared.publicPlan);
  const unappliedExitCode = applicableFixesAvailable ? 0 : exitCode;
  if (!options.yes) {
    if (review.format === "text" && io.stdinIsTTY && io.stdoutIsTTY) {
      if (!(await promptForFixPlan(run, review))) {
        summarize(run, { outcome: "cancelled" });
        await finishWithoutApplying(
          run,
          review,
          unappliedExitCode,
          applicableFixesAvailable
            ? "Zedbee fix cancelled.\n"
            : "Zedbee fix closed.\n",
        );
        return unappliedExitCode;
      }
    } else {
      await finishWithoutApplying(
        run,
        review,
        unappliedExitCode,
        applicableFixesAvailable
          ? "Run zedbee fix --yes to apply this plan.\n"
          : "No trustworthy managed fixes are available to apply.\n",
      );
      return unappliedExitCode;
    }
  }
  if (!applicableFixesAvailable) {
    await finishWithoutApplying(
      run,
      review,
      exitCode,
      "No trustworthy managed fixes are available to apply.\n",
    );
    return exitCode;
  }

  const result = await applyConfirmedPlan(run, prepared);
  const finalExitCode = Math.max(result.exitCode, exitCode) as 0 | 1;
  await writeFixResult(run, review, result, finalExitCode);
  return finalExitCode;
}

export async function executeFixCommand(
  options: FixCommandOptions,
  io: CommandIO,
  dependencies: FixCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<0 | 1 | 2> {
  const started = performance.now();
  const run: FixRun = {
    options,
    io,
    dependencies,
    executor: options.executor ?? createCommandExecutor(options.service),
    stages: {},
    diagnosticEntries: [],
    reportMaintenance: undefined,
    cleanupFailed: false,
    applying: undefined,
    appliedResult: undefined,
  };
  try {
    return await runFix(run);
  } catch (error) {
    reportFixFailure(run, error);
    return 2;
  } finally {
    try {
      await closeExecutor(run);
    } catch {
      if (!run.cleanupFailed) io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
      run.cleanupFailed = true;
    }
    if (options.debug)
      writeCommandDiagnostics(io, {
        command: "fix",
        durationMs: performance.now() - started,
        stages: run.stages,
        entries: run.diagnosticEntries,
        cancelled: options.signal?.aborted === true,
        cleanupFailed: run.cleanupFailed,
        reportMaintenance: run.reportMaintenance,
      });
    if (run.cleanupFailed) return 2;
  }
}
