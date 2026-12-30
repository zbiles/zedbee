import { LIMITS } from "../../settings/limits.js";
import { Environment } from "../../settings/environment.js";
import { type FixPromptOptions } from "../shared/ink-options.js";
import {
  renderPlanText,
  cleanupFailureDetails,
  publicPlan,
  renderResultText,
  renderWarnings,
} from "../../fixes/presentation.js";
import { maintainPlan } from "../../fixes/plan-store.js";
import type { TelemetrySummary } from "../../telemetry/client.js";
import { validConfigPath } from "../../configuration/selection-path.js";
import { buildFixPlan } from "../../fixes/build-plan.js";
import { applyFixPlan } from "../../fixes/apply-plan.js";
import {
  FixApplyCleanupError,
  FixApplyInterruptedError,
} from "../../fixes/apply-errors.js";
import { createCommandExecutor } from "../shared/executor.js";
import type { AnalyzerExecutor } from "../../checks/runner/executor.js";
import { AnalysisSessionCleanupError } from "../../scan/cleanup-failure.js";
import {
  writeCommandDiagnostics,
  SNAPSHOT_CLEANUP_WARNING,
  type DiagnosticEntry,
  timeCommandStage,
  type DiagnosticTimings,
} from "../shared/diagnostics.js";
import {
  type FixPlan,
  type FixResult,
  type PreparedFixPlan,
} from "../../fixes/types.js";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../../checks/results/fix-candidate.js";
import { hasApplicableFixes } from "../../fixes/availability.js";
import { GitClient } from "../../git/client.js";
import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import {
  createTemporaryReportStore,
  type TemporaryReportStore,
  type TemporaryReportResult,
} from "../../reports/temporary/store.js";
import { terminalColorEnabled } from "../../terminal/text/style.js";

import {
  deliverDashboard,
  useStaticDashboard,
} from "../../reports/static-dashboard.js";

export interface FixCommandOptions {
  readonly telemetrySummary?: (value: TelemetrySummary) => void;
  readonly service?: boolean;
  readonly executor?: AnalyzerExecutor;
  readonly cwd: string;
  readonly check?: FixableCheckId;
  readonly yes: boolean;
  readonly format: "auto" | "text" | "json";
  readonly configPath?: string;
  readonly color: boolean;
  readonly animations: boolean;
  readonly signal?: AbortSignal;
  readonly diagnostics?: boolean;
  /** Invocation-only consent for project Prettier execution. */
  readonly projectPrettierTrust?: boolean;
}

export interface FixCommandIO {
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

export interface FixCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  buildFixPlan(
    options: Parameters<typeof buildFixPlan>[0],
  ): Promise<PreparedFixPlan>;
  applyFixPlan(
    plan: PreparedFixPlan,
    options?: {
      readonly signal?: AbortSignal;
      readonly executor?: AnalyzerExecutor;
      /** Invocation-only consent carried in memory, never the serialized plan. */
      readonly projectPrettierTrust?: boolean;
    },
  ): Promise<FixResult>;
  /** Injected by the interactive UI task; the command remains safe until then. */
  confirm(plan: FixPlan, options: FixPromptOptions): Promise<boolean>;
  renderResultDashboard?(
    plan: FixPlan,
    result: FixResult,
    options: { readonly width: number; readonly color: boolean },
  ): Promise<void>;
  store: TemporaryReportStore;
}

async function renderResultDashboard(
  plan: FixPlan,
  result: FixResult,
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  const { runInkFixResult } = await import("./result-dashboard.js");
  await runInkFixResult(plan, result, options);
}

const DEFAULT_DEPENDENCIES: FixCommandDependencies = {
  async resolveRepositoryRoot(cwd) {
    return (await new GitClient(cwd).run(["rev-parse", "--show-toplevel"]))
      .stdout;
  },
  buildFixPlan,
  applyFixPlan,
  async confirm(plan, options) {
    const { runFixPrompt } = await import("./app.js");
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

function formatFor(options: FixCommandOptions): "text" | "json" {
  return options.format === "json" ? "json" : "text";
}

function cleanupDiagnosis(
  error: unknown,
): AnalysisSessionCleanupError | undefined {
  if (error instanceof AnalysisSessionCleanupError) return error;
  if (!(error instanceof Error)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, "cleanupFailure");
  return descriptor !== undefined &&
    "value" in descriptor &&
    descriptor.value instanceof AnalysisSessionCleanupError
    ? descriptor.value
    : undefined;
}

/** What every step of one fix invocation shares, including what to clean up. */
interface FixRun {
  readonly options: FixCommandOptions;
  readonly io: FixCommandIO;
  readonly dependencies: FixCommandDependencies;
  readonly executor: AnalyzerExecutor;
  readonly stages: DiagnosticTimings;
  readonly diagnosticEntries: DiagnosticEntry[];
  reportMaintenance: unknown;
  cleanupFailed: boolean;
  /** Set once writes may have started. */
  applying: PreparedFixPlan | undefined;
  /** Set once every write finished. */
  appliedResult: FixResult | undefined;
}

/** A plan ready to show, with where its full report was saved. */
interface FixReview {
  readonly prepared: PreparedFixPlan;
  readonly format: "text" | "json";
  readonly maintenance: TemporaryReportResult;
}

/** Closes only an executor this command created; a caller keeps its own. */
function closeExecutor({ options, executor }: FixRun): Promise<void> {
  return options.executor === undefined ? executor.close() : Promise.resolve();
}

function summarize({ options }: FixRun, value: TelemetrySummary): void {
  try {
    options.telemetrySummary?.(value);
  } catch {}
}

function resultText(run: FixRun, plan: FixPlan, result: FixResult): string {
  const { options, io } = run;
  return renderResultText(
    plan,
    result,
    terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
  );
}

/** Builds the plan. Undefined means the configuration path was rejected. */
async function prepareFixPlan(
  run: FixRun,
): Promise<PreparedFixPlan | undefined> {
  const { options, io, dependencies, executor, stages } = run;
  const repositoryRoot = await timeCommandStage(stages, "repository", () =>
    dependencies.resolveRepositoryRoot(options.cwd),
  );
  const configPath =
    options.configPath === undefined
      ? undefined
      : validConfigPath(repositoryRoot, options.configPath);
  if (options.configPath !== undefined && configPath === undefined) {
    io.writeStderr(
      "Zedbee configuration must be a .jsonc file inside the repository.\n",
    );
    return undefined;
  }
  return timeCommandStage(stages, "analysis", () =>
    dependencies.buildFixPlan({
      executor,
      repositoryRoot,
      selectedChecks:
        options.check === undefined ? FIXABLE_CHECK_IDS : [options.check],
      ...(configPath === undefined ? {} : { configPath }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
    }),
  );
}

async function reviewFixPlan(
  run: FixRun,
  prepared: PreparedFixPlan,
): Promise<FixReview> {
  const { options, dependencies, stages, diagnosticEntries } = run;
  summarize(run, {
    check_ids: [...prepared.publicPlan.selectedChecks],
    skipped_count: Math.min(
      LIMITS.telemetry.count,
      prepared.publicPlan.summary.skipped,
    ),
  });
  const format = formatFor(options);
  diagnosticEntries.push(
    ...(prepared.publicPlan.checks ?? []).flatMap((check) => check.issues),
  );
  const maintenance = await timeCommandStage(stages, "report", () =>
    maintainPlan(
      prepared,
      dependencies.store,
      format === "text",
      options.diagnostics === true,
    ),
  );
  run.reportMaintenance = maintenance.diagnostics;
  return { prepared, format, maintenance };
}

function writePlan(
  { options, io }: FixRun,
  { prepared, format, maintenance }: FixReview,
): void {
  if (format === "json") {
    io.writeStdout(
      `${JSON.stringify(publicPlan(prepared.publicPlan, false), null, 2)}\n`,
    );
  } else {
    io.writeStdout(
      renderPlanText(
        prepared.publicPlan,
        maintenance.reportPath,
        terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
      ),
    );
  }
}

/** Shows the plan without applying it, with a closing note for text output. */
async function finishWithoutApplying(
  run: FixRun,
  review: FixReview,
  note?: string,
): Promise<void> {
  const { io } = run;
  await closeExecutor(run);
  writePlan(run, review);
  if (note !== undefined && review.format === "text") io.writeStdout(note);
  io.writeStderr(renderWarnings(review.maintenance.warnings));
}

function promptForFixPlan(
  { options, io, dependencies }: FixRun,
  { prepared, maintenance }: FixReview,
): Promise<boolean> {
  return dependencies.confirm(prepared.publicPlan, {
    width: io.width,
    color: options.color && !new Environment(io.env).noColor,
    animations: options.animations && !new Environment(io.env).noColor,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(maintenance.reportPath === undefined
      ? {}
      : { reportPath: maintenance.reportPath }),
  });
}

async function applyConfirmedPlan(
  run: FixRun,
  prepared: PreparedFixPlan,
): Promise<FixResult> {
  const { options, dependencies, executor, stages, diagnosticEntries } = run;
  options.signal?.throwIfAborted();
  run.applying = prepared;
  const result = await timeCommandStage(stages, "apply", () =>
    dependencies.applyFixPlan(prepared, {
      executor,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
    }),
  );
  run.appliedResult = result;
  summarize(run, {
    outcome: "applied",
    applied_count: Math.min(LIMITS.telemetry.count, result.appliedFixes),
  });
  diagnosticEntries.push(...result.issues);
  await closeExecutor(run);
  if (options.signal?.aborted) throw new FixApplyInterruptedError(result);
  return result;
}

async function writeFixResult(
  run: FixRun,
  { prepared, format, maintenance }: FixReview,
  result: FixResult,
): Promise<void> {
  const { options, io, dependencies } = run;
  const writeResult = () =>
    io.writeStdout(resultText(run, prepared.publicPlan, result));
  if (format === "json") {
    io.writeStdout(
      `${JSON.stringify(publicPlan(prepared.publicPlan, true, { result }), null, 2)}\n`,
    );
  } else if (useStaticDashboard(options.format, io)) {
    await deliverDashboard(
      () =>
        (dependencies.renderResultDashboard ?? renderResultDashboard)(
          prepared.publicPlan,
          result,
          {
            width: io.width,
            color: options.color && !new Environment(io.env).noColor,
          },
        ),
      writeResult,
    );
  } else writeResult();
  io.writeStderr(renderWarnings(maintenance.warnings));
}

async function runFix(run: FixRun): Promise<0 | 1 | 2> {
  const { options, io } = run;
  options.signal?.throwIfAborted();
  const prepared = await prepareFixPlan(run);
  if (prepared === undefined) return 2;
  const review = await reviewFixPlan(run, prepared);
  const { exitCode } = prepared.publicPlan;
  if (exitCode === 2) {
    await finishWithoutApplying(run, review);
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
      "No trustworthy managed fixes are available to apply.\n",
    );
    return exitCode;
  }

  const result = await applyConfirmedPlan(run, prepared);
  await writeFixResult(run, review, result);
  return Math.max(result.exitCode, exitCode) as 0 | 1;
}

/** Reports a failure, first showing any fixes that were already written. */
function reportFixFailure(run: FixRun, error: unknown): void {
  const { options, io, applying, appliedResult, diagnosticEntries } = run;
  const cleanup = cleanupDiagnosis(error);
  run.cleanupFailed = cleanup !== undefined;
  const details =
    cleanup === undefined ? undefined : cleanupFailureDetails(cleanup);
  const retainedResult =
    cleanup instanceof FixApplyCleanupError
      ? cleanup.result
      : error instanceof FixApplyInterruptedError
        ? error.result
        : appliedResult;
  if (
    applying !== undefined &&
    (cleanup !== undefined || error instanceof FixApplyInterruptedError) &&
    retainedResult !== undefined
  ) {
    summarize(run, {
      applied_count: Math.min(
        LIMITS.telemetry.count,
        retainedResult.appliedFixes,
      ),
    });
    if (appliedResult === undefined)
      diagnosticEntries.push(...retainedResult.issues);
    if (formatFor(options) === "json") {
      io.writeStdout(
        `${JSON.stringify(publicPlan(applying.publicPlan, true, { result: retainedResult, cleanupFailure: details, interrupted: options.signal?.aborted === true }), null, 2)}\n`,
      );
    } else {
      io.writeStdout(resultText(run, applying.publicPlan, retainedResult));
    }
  }
  if (run.cleanupFailed) {
    io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
    if (details?.path !== undefined)
      io.writeStderr(`Path: ${opaqueTemporaryReportPath(details.path)}\n`);
    if (details !== undefined)
      io.writeStderr(`Remediation: ${details.remediation}\n`);
  }
  if (options.signal?.aborted === true) {
    io.writeStderr("Zedbee fix was interrupted.\n");
  } else {
    io.writeStderr("Zedbee could not complete the managed fix.\n");
  }
}

export async function executeFixCommand(
  options: FixCommandOptions,
  io: FixCommandIO,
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
    if (options.diagnostics)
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
