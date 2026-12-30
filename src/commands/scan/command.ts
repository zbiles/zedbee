import { defined } from "../../shared/defined.js";
import { LIMITS } from "../../settings/limits.js";
import { Environment } from "../../settings/environment.js";
import type { CheckId } from "../../configuration/schema.js";
import { validConfigPath } from "../../configuration/selection-path.js";
import { inspectHookMaintenance } from "../../hooks/update-notice.js";
import {
  prepareTerminalPresentation,
  type TerminalPresentation,
} from "../../reports/presentation.js";
import { selectOutputFormat } from "../../reports/output-format.js";

export {
  selectOutputFormat,
  normalizeTerminalWidth,
  signalExitCode,
} from "../../reports/output-format.js";
import { createTemporaryReportStore } from "../../reports/temporary/store.js";
import { createTextScanProgress } from "../../reports/text-scan-progress.js";
import { hasAnalysisCleanupFailure } from "../../scan/cleanup-failure.js";
import { withUnreportableCleanupFailure } from "../../scan/incomplete-report.js";
import type { ScanReport } from "../../scan/report.js";
import type { ReportingSurface } from "../../scan/reporting-options.js";
import { runScan } from "../../scan/run-scan.js";
import { TELEMETRY_CHECK_IDS } from "../../telemetry/schema.js";
import type { InkRenderOptions } from "../shared/ink-options.js";
import {
  SNAPSHOT_CLEANUP_WARNING,
  timeCommandStage,
  writeCommandDiagnostics,
} from "../shared/diagnostics.js";
import { isRebase } from "./rebase-output.js";
import { resolveGitRepositoryRoot } from "../../git/repository-root.js";
import { runScanOptions } from "./options.js";
import { writeScanReport } from "./output.js";
import {
  closeExecutor,
  closeSession,
  createScanRun,
  withScanSetup,
  type PreparedScanRun,
  type ScanCommandDependencies,
  type ScanCommandOptions,
  type ScanRun,
} from "./run.js";
import type { CommandIO } from "../shared/command-io.js";

export type { RequestedOutputFormat } from "../../scan/reporting-options.js";
export type OutputFormat = ReportingSurface;

export type { ScanCommandDependencies, ScanCommandOptions } from "./run.js";

const TEMPORARY_REPORT_STORE = createTemporaryReportStore();

const DEFAULT_DEPENDENCIES: ScanCommandDependencies = {
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  scan: runScan,
  readScanTiming: TEMPORARY_REPORT_STORE.readTiming,
  writeScanTiming: TEMPORARY_REPORT_STORE.writeTiming,
  async openInk(options, onError) {
    const { openInkSession } = await import("./screens/ink-session.js");
    return openInkSession(options, onError);
  },
  async preparePresentation(report, options) {
    return prepareTerminalPresentation(report, {
      ...options,
      store: TEMPORARY_REPORT_STORE,
    });
  },
};

/** Settles the paths and output format; undefined means a rejected config. */
async function prepareScanRun(
  run: ScanRun,
): Promise<PreparedScanRun | undefined> {
  run.options.signal?.throwIfAborted();
  const repositoryRoot = await timeCommandStage(run.stages, "repository", () =>
    run.dependencies.resolveRepositoryRoot(run.options.cwd),
  );
  const configPath =
    run.options.configPath === undefined
      ? undefined
      : validConfigPath(repositoryRoot, run.options.configPath);
  try {
    run.options.telemetryObserver?.observeRepository?.(
      repositoryRoot,
      run.options.cwd,
    );
  } catch {}
  if (run.options.configPath !== undefined && configPath === undefined) {
    run.io.writeStderr(
      "Zedbee configuration must be a .jsonc file inside the repository.\n",
    );
    return undefined;
  }

  const format = selectOutputFormat(
    run.options.format,
    run.io.stdinIsTTY,
    run.io.stdoutIsTTY,
    run.io.width,
    run.io.env,
  );
  const compactRebase =
    run.options.hookInvocation === true &&
    run.options.format === "auto" &&
    run.options.baseRef === undefined &&
    run.options.merge !== true &&
    run.options.debug !== true &&
    (await isRebase(repositoryRoot));
  const textProgress =
    format === "text" && !compactRebase
      ? createTextScanProgress((line) => run.io.writeStderr(line))
      : undefined;
  return withScanSetup(run, {
    repositoryRoot,
    configPath,
    format,
    compactRebase,
    textProgress,
  });
}

async function startInkSession(run: PreparedScanRun): Promise<void> {
  const color = run.options.color && !new Environment(run.io.env).noColor;
  const requestedInkFormat: InkRenderOptions["requestedFormat"] =
    run.options.format === "auto" ? "auto" : "ink";
  const inkOptions = {
    requestedFormat: requestedInkFormat,
    color,
    animations: run.options.animations,
    width: run.io.width,
    ...defined({ signal: run.options.signal }),
  };

  if (run.format === "ink" && !run.compactRebase) {
    try {
      run.session = await run.dependencies.openInk(inkOptions, () => {
        run.renderingFailed = true;
      });
    } catch {
      run.renderingFailed = true;
    }
  }
}

async function analyze(run: PreparedScanRun): Promise<ScanReport> {
  const scanOptions = runScanOptions(run);
  await startInkSession(run);
  return timeCommandStage(run.stages, "analysis", async () => {
    const stop = run.textProgress?.start();
    try {
      return await run.dependencies.scan(scanOptions);
    } finally {
      stop?.();
    }
  });
}

/** Closes the executor early so a cleanup failure still reaches the report. */
async function closeAnalysis(
  run: PreparedScanRun,
  report: ScanReport,
): Promise<ScanReport> {
  try {
    await closeExecutor(run);
  } catch {
    run.cleanupFailed = true;
    if (
      !report.checks.some(
        (check) => check.error?.code === "SNAPSHOT_CLEANUP_FAILED",
      )
    ) {
      report = withUnreportableCleanupFailure(
        report,
        performance.now() - run.started,
      );
    }
    run.io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
  }
  return report;
}

async function recordScan(
  run: PreparedScanRun,
  report: ScanReport,
): Promise<void> {
  if (run.timingRequest !== undefined && report.outcome !== "incomplete") {
    await run.dependencies
      .writeScanTiming?.({
        ...run.timingRequest,
        durationMs: report.durationMs,
      })
      .catch(() => {});
  }
  run.diagnosticEntries = report.checks.map((check) => ({
    durationMs: check.durationMs,
    checkId: check.checkId,
    status: check.status,
    ...(check.error?.diagnostic === undefined
      ? {}
      : { diagnostic: check.error.diagnostic }),
  }));
}

async function withHookMaintenance(
  run: PreparedScanRun,
  report: ScanReport,
): Promise<ScanReport> {
  const { installedCliCommand, hookUpdate } = await inspectHookMaintenance(
    run.repositoryRoot,
    new Environment(run.io.env).huskyDisabled,
  );
  if (installedCliCommand !== undefined)
    report = { ...report, installedCliCommand };
  if (hookUpdate !== undefined) report = { ...report, hookUpdate };
  return report;
}

async function presentReport(
  run: PreparedScanRun,
  report: ScanReport,
): Promise<TerminalPresentation> {
  const presentation = await timeCommandStage(run.stages, "report", () =>
    run.dependencies.preparePresentation(report, {
      requestedFormat: run.options.format,
      selectedFormat: run.format,
      ...(run.options.debug === true ? { diagnostics: true } : {}),
    }),
  );
  run.reportMaintenance = presentation.maintenanceDiagnostics;
  run.options.signal?.throwIfAborted();

  return presentation;
}

function observeScanReport(run: ScanRun, report: ScanReport): void {
  try {
    run.options.telemetryObserver?.scanReport?.(report);
    run.options.telemetrySummary?.({
      empty_input: report.changedFileCount === 0,
      check_ids: [
        ...new Set(
          report.checks
            .filter((check) => check.status !== "skipped")
            .map((check) => check.checkId),
        ),
      ].filter((id): id is CheckId =>
        TELEMETRY_CHECK_IDS.includes(id as CheckId),
      ),
      finding_count: Math.min(
        LIMITS.telemetry.count,
        report.summary.findings.length,
      ),
    });
  } catch {
    /* Metadata observers cannot change the scan result. */
  }
}

function handleScanFailure(run: ScanRun, error: unknown): 2 {
  if (hasAnalysisCleanupFailure(error) && !run.cleanupFailed) {
    run.cleanupFailed = true;
    run.io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
  }
  if (run.options.signal?.aborted === true) {
    return 2;
  }
  run.io.writeStderr("Zedbee could not complete the scan.\n");
  return 2;
}

async function finishScanRun(run: ScanRun): Promise<void> {
  await closeSession(run);
  try {
    await closeExecutor(run);
  } catch {
    if (!run.cleanupFailed) run.io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
    run.cleanupFailed = true;
  }
  if (run.options.debug)
    writeCommandDiagnostics(run.io, {
      command: "scan",
      durationMs: performance.now() - run.started,
      stages: run.stages,
      entries: run.diagnosticEntries,
      cancelled: run.options.signal?.aborted === true,
      cleanupFailed: run.cleanupFailed,
      renderingFailed: run.renderingFailed,
      reportMaintenance: run.reportMaintenance,
      scanDiagnostics: run.scanDiagnostics,
    });
}

export async function executeScanCommand(
  options: ScanCommandOptions,
  io: CommandIO,
  dependencies: ScanCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<0 | 1 | 2> {
  const run = createScanRun(options, io, dependencies);
  try {
    const prepared = await prepareScanRun(run);
    if (prepared === undefined) return 2;
    let report = await closeAnalysis(prepared, await analyze(prepared));
    await recordScan(prepared, report);
    options.signal?.throwIfAborted();
    report = await withHookMaintenance(prepared, report);
    const presentation = await presentReport(prepared, report);
    await writeScanReport(prepared, report, presentation);
    observeScanReport(run, report);
    return report.exitCode;
  } catch (error) {
    return handleScanFailure(run, error);
  } finally {
    await finishScanRun(run);
    if (run.cleanupFailed) return 2;
  }
}
