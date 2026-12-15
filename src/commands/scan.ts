import { isRebase, compactRebaseLine } from "./rebase-output.js";
import { coldScanReference } from "../reporting/cold-scan-reference.js";
import { selectOutputFormat } from "../reporting/scan-output.js";
import { createHash } from "node:crypto";
import { parseTemporaryReportMaxAge } from "../reporting/report-age.js";
export {
  selectOutputFormat,
  normalizeTerminalWidth,
  signalExitCode,
} from "../reporting/scan-output.js";
import {
  localScanDiagnostics,
  type LocalScanDiagnostics,
} from "../diagnostics/local-scan-diagnostics.js";
import { ZEDBEE_VERSION } from "../core/package-version.js";
import { TELEMETRY_CHECK_IDS } from "../telemetry/schema.js";
import type {
  TelemetrySummary,
  CommandTelemetry,
} from "../telemetry/client.js";
import { validConfigPath } from "../config/selection-path.js";
import { renderJson } from "../renderers/json.js";
import { renderSarif } from "../renderers/sarif.js";
import { renderText } from "../renderers/text.js";
import { terminalColorEnabled } from "../renderers/terminal-style.js";
import {
  prepareTerminalPresentation,
  type PreparePresentationOptions,
  type TerminalPresentation,
} from "../reporting/presentation.js";
import {
  createTemporaryReportStore,
  type ReportMaintenanceWarning,
} from "../reporting/temporary-reports.js";
import { opaqueTemporaryReportPath } from "../reporting/report-path.js";
import { runScan, type RunScanOptions } from "../scan/run-scan.js";
import { inspectHookMaintenance } from "../hooks/update-notice.js";
import { withUnreportableCleanupFailure } from "../scan/incomplete-report.js";
import { createCommandExecutor } from "./executor.js";
import type { AnalyzerExecutor } from "../checks/runner/executor.js";
import type { ScanReport } from "../scan/report.js";
import { createTextScanProgress } from "../reporting/text-scan-progress.js";
import type { ScanEvent } from "../checks/events.js";
import { hasAnalysisCleanupFailure } from "../scan/analysis-failure.js";
import {
  writeCommandDiagnostics,
  SNAPSHOT_CLEANUP_WARNING,
  type DiagnosticEntry,
  timeCommandStage,
  type DiagnosticTimings,
} from "./diagnostics.js";
import { resolveGitRepositoryRoot } from "./repository-root.js";
import type {
  ReportingSurface,
  RequestedOutputFormat,
  SourceExcerptOverride,
} from "../scan/reporting-options.js";

export type { RequestedOutputFormat } from "../scan/reporting-options.js";
export type OutputFormat = ReportingSurface;

export interface ScanCommandOptions {
  merge?: boolean;
  hookInvocation?: boolean;
  readonly telemetrySummary?: (value: TelemetrySummary) => void;
  readonly telemetryObserver?: Pick<
    CommandTelemetry,
    "observeRepository" | "scanReport" | "performanceSummary"
  >;
  service?: boolean;
  executor?: AnalyzerExecutor;
  cwd: string;
  format: RequestedOutputFormat;
  color: boolean;
  animations: boolean;
  baseRef?: string;
  configPath?: string;
  sourceExcerpts?: SourceExcerptOverride;
  diagnosticMessages?: "contextual" | "source-free";
  timeout?: string;
  noTimeout?: boolean;
  diagnostics?: boolean;
  cache?: false;
  signal?: AbortSignal;
  /** Invocation-only consent for project Prettier execution. */
  projectPrettierTrust?: boolean;
}

export interface ScanCommandIO {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  width: number;
  env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

export interface InkRenderOptions {
  requestedFormat: "auto" | "ink";
  color: boolean;
  animations: boolean;
  width: number;
  signal?: AbortSignal;
}

export interface ScanCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  scan(options: RunScanOptions): Promise<ScanReport>;
  readScanTiming?: typeof TEMPORARY_REPORT_STORE.readTiming;
  writeScanTiming?: typeof TEMPORARY_REPORT_STORE.writeTiming;
  openInk(options: InkRenderOptions, onError: () => void): Promise<InkSession>;
  preparePresentation(
    report: ScanReport,
    options: Omit<PreparePresentationOptions, "store">,
  ): Promise<TerminalPresentation>;
}

/** Presentation observes controller-owned analysis and never prepares reports. */
export interface InkSession {
  update(event: ScanEvent): void;
  finish(report: ScanReport, presentation: TerminalPresentation): Promise<void>;
  close(): Promise<void>;
}

const TEMPORARY_REPORT_STORE = createTemporaryReportStore();

function renderMaintenanceWarnings(
  warnings: readonly ReportMaintenanceWarning[],
): string {
  if (warnings.length === 0) return "";
  return `${warnings
    .flatMap((warning) => [
      "REPORT MAINTENANCE WARNING",
      warning.code.replaceAll("_", " "),
      `Issue: ${warning.message}`,
      ...(warning.path === undefined
        ? []
        : [`Path: ${opaqueTemporaryReportPath(warning.path)}`]),
    ])
    .join("\n")}\n`;
}

function writeMaintenanceWarnings(
  io: ScanCommandIO,
  warnings: readonly ReportMaintenanceWarning[],
): void {
  const output = renderMaintenanceWarnings(warnings);
  if (output !== "") io.writeStderr(output);
}

function writeGitSoftTimeoutWarning(io: ScanCommandIO): void {
  io.writeStderr(
    "GIT SOFT TIMEOUT\nA Git command is still running after resources.git.softTimeout. Zedbee is waiting for it to finish.\n",
  );
}

const DEFAULT_DEPENDENCIES: ScanCommandDependencies = {
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  scan: runScan,
  readScanTiming: TEMPORARY_REPORT_STORE.readTiming,
  writeScanTiming: TEMPORARY_REPORT_STORE.writeTiming,
  async openInk(options, onError) {
    const { openInkSession } = await import("../ui/render-ink.js");
    return openInkSession(options, onError);
  },
  async preparePresentation(report, options) {
    return prepareTerminalPresentation(report, {
      ...options,
      store: TEMPORARY_REPORT_STORE,
    });
  },
};

export async function executeScanCommand(
  options: ScanCommandOptions,
  io: ScanCommandIO,
  dependencies: ScanCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<0 | 1 | 2> {
  const started = performance.now();
  const stages: DiagnosticTimings = {};
  let diagnosticEntries: readonly DiagnosticEntry[] = [];
  let scanDiagnostics: LocalScanDiagnostics | undefined;
  let reportMaintenance: unknown;
  let cleanupFailed = false;
  let session: InkSession | undefined;
  let renderingFailed = false;
  const executor = options.executor ?? createCommandExecutor(options.service);
  const closeExecutor = () =>
    options.executor === undefined ? executor.close() : Promise.resolve();
  const close = async (): Promise<void> => {
    const active = session;
    session = undefined;
    try {
      await active?.close();
    } catch {
      renderingFailed = true;
    }
  };
  try {
    options.signal?.throwIfAborted();
    const repositoryRoot = await timeCommandStage(stages, "repository", () =>
      dependencies.resolveRepositoryRoot(options.cwd),
    );
    const configPath =
      options.configPath === undefined
        ? undefined
        : validConfigPath(repositoryRoot, options.configPath);
    try {
      options.telemetryObserver?.observeRepository?.(
        repositoryRoot,
        options.cwd,
      );
    } catch {}
    if (options.configPath !== undefined && configPath === undefined) {
      io.writeStderr(
        "Zedbee configuration must be a .jsonc file inside the repository.\n",
      );
      return 2;
    }

    const format = selectOutputFormat(
      options.format,
      io.stdinIsTTY,
      io.stdoutIsTTY,
      io.width,
      io.env,
    );
    const compactRebase =
      options.hookInvocation === true &&
      options.format === "auto" &&
      options.baseRef === undefined &&
      options.merge !== true &&
      options.diagnostics !== true &&
      (await isRebase(repositoryRoot));
    const textProgress =
      format === "text" && !compactRebase
        ? createTextScanProgress((line) => io.writeStderr(line))
        : undefined;
    let timingRequest:
      { repositoryRoot: string; maxAgeMs: number; scope: string } | undefined;
    const scanOptions: RunScanOptions = {
      executor,
      repositoryRoot,
      ...(options.format === "auto" && (format === "text" || format === "ink")
        ? { showColdScanReference: true }
        : {}),
      ...(options.format === "auto" &&
      (format === "text" || format === "ink") &&
      options.cache !== false &&
      options.executor === undefined &&
      options.baseRef === undefined &&
      options.merge !== true
        ? {
            async onTimingScope(scope: string, maxAge: string) {
              try {
                timingRequest = {
                  repositoryRoot,
                  maxAgeMs: parseTemporaryReportMaxAge(maxAge),
                  scope: createHash("sha256")
                    .update(
                      JSON.stringify({
                        scope,
                        version: ZEDBEE_VERSION,
                        service: options.service ?? true,
                        trust: options.projectPrettierTrust === true,
                      }),
                    )
                    .digest("hex"),
                };
                const previous =
                  await dependencies.readScanTiming?.(timingRequest);
                if (previous !== undefined && previous >= 3000) {
                  if (compactRebase) return;
                  if (format === "ink")
                    session?.update({
                      type: "scan-timing-history",
                      checkId: "zedbee",
                      target: ".",
                      timestamp: performance.now(),
                      durationMs: previous,
                    });
                  else
                    io.writeStderr(
                      `A similar previous scan took about ${Math.round(previous / 1000)}s; this scan may differ.\n`,
                    );
                }
              } catch {
                timingRequest = undefined;
              }
            },
          }
        : {}),
      ...(options.baseRef === undefined || options.merge === true
        ? {
            merge:
              options.merge === true
                ? ("required" as const)
                : ("auto" as const),
            mergeEnvironment: io.env,
          }
        : {}),
      reportingSurface: format,
      ...(options.cache === false ? { cache: false as const } : {}),
      ...(options.baseRef === undefined ? {} : { baseRef: options.baseRef }),
      ...(options.sourceExcerpts === undefined
        ? {}
        : { sourceExcerpts: options.sourceExcerpts }),
      ...(configPath === undefined ? {} : { configPath }),
      ...(options.diagnosticMessages === undefined
        ? {}
        : { diagnosticMessages: options.diagnosticMessages }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      ...(options.noTimeout ? { noTimeout: true } : {}),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
      onPerformanceSummary(summary) {
        scanDiagnostics = localScanDiagnostics({
          schemaVersion: 1,
          scope: "scan-run",
          swarmVersion: ZEDBEE_VERSION,
          performance: summary,
        });
        options.telemetryObserver?.performanceSummary?.(summary);
      },
      onConfigurationSummary(summary) {
        try {
          options.telemetrySummary?.({
            profile: summary.profile,
            enabled_check_ids: summary.enabledCheckIds.filter((id) =>
              TELEMETRY_CHECK_IDS.includes(id),
            ),
          });
        } catch {
          // Metadata observers cannot change the scan result.
        }
      },
      onEvent(event) {
        // Event observers must never change the analyzer outcome.
        try {
          textProgress?.update(event);
          if (!compactRebase && event.type === "scan-cold-reference") {
            if (format === "text")
              io.writeStderr(coldScanReference(event.workload) + "\n");
          }
          if (format === "ink" && !renderingFailed) session?.update(event);
          else if (event.type === "git-soft-timeout")
            writeGitSoftTimeoutWarning(io);
        } catch {
          if (format === "ink") renderingFailed = true;
        }
      },
    };
    const color = options.color && io.env.NO_COLOR === undefined;
    const requestedInkFormat: InkRenderOptions["requestedFormat"] =
      options.format === "auto" ? "auto" : "ink";
    const inkOptions = {
      requestedFormat: requestedInkFormat,
      color,
      animations: options.animations,
      width: io.width,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    };

    if (format === "ink" && !compactRebase) {
      try {
        session = await dependencies.openInk(inkOptions, () => {
          renderingFailed = true;
        });
      } catch {
        renderingFailed = true;
      }
    }

    let report = await timeCommandStage(stages, "analysis", async () => {
      const stop = textProgress?.start();
      try {
        return await dependencies.scan(scanOptions);
      } finally {
        stop?.();
      }
    });
    try {
      await closeExecutor();
    } catch {
      cleanupFailed = true;
      if (
        !report.checks.some(
          (check) => check.error?.code === "SNAPSHOT_CLEANUP_FAILED",
        )
      ) {
        report = withUnreportableCleanupFailure(
          report,
          performance.now() - started,
        );
      }
      io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
    }
    if (timingRequest !== undefined && report.outcome !== "incomplete") {
      await dependencies
        .writeScanTiming?.({ ...timingRequest, durationMs: report.durationMs })
        .catch(() => {});
    }
    diagnosticEntries = report.checks.map((check) => ({
      durationMs: check.durationMs,
      checkId: check.checkId,
      status: check.status,
      ...(check.error?.diagnostic === undefined
        ? {}
        : { diagnostic: check.error.diagnostic }),
    }));
    options.signal?.throwIfAborted();
    const { installedCliCommand, hookUpdate } = await inspectHookMaintenance(
      repositoryRoot,
      io.env.HUSKY === "0",
    );
    if (installedCliCommand !== undefined)
      report = { ...report, installedCliCommand };
    if (hookUpdate !== undefined) report = { ...report, hookUpdate };
    const presentation = await timeCommandStage(stages, "report", () =>
      dependencies.preparePresentation(report, {
        requestedFormat: options.format,
        selectedFormat: format,
        ...(options.diagnostics === true ? { diagnostics: true } : {}),
      }),
    );
    reportMaintenance = presentation.maintenanceDiagnostics;
    options.signal?.throwIfAborted();

    const compactLine = compactRebase
      ? compactRebaseLine(report, presentation)
      : undefined;
    if (compactLine !== undefined) {
      io.writeStdout(`${compactLine}\n`);
    } else if (compactRebase && format === "ink") {
      io.writeStdout(
        renderText(report, {
          width: io.width,
          color: terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
          presentation,
        }),
      );
    } else if (format === "json") {
      const json = renderJson(report);
      io.writeStdout(json);
      writeMaintenanceWarnings(io, presentation.warnings);
    } else if (format === "sarif") {
      const sarif = renderSarif(report);
      io.writeStdout(`${sarif}\n`);
      writeMaintenanceWarnings(io, presentation.warnings);
    } else if (format === "text") {
      io.writeStdout(
        renderText(report, {
          width: io.width,
          color: terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
          presentation,
        }),
      );
    } else {
      if (!renderingFailed) {
        try {
          await session?.finish(report, presentation);
        } catch (error) {
          if (options.signal?.aborted === true) throw error;
          renderingFailed = true;
        }
      }
      await close();
      options.signal?.throwIfAborted();
      if (renderingFailed) {
        io.writeStdout(
          renderText(report, {
            width: io.width,
            color: terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
            presentation: {
              ...presentation,
              automatic: false,
              findings: report.summary.findings,
              abbreviated: false,
            },
          }),
        );
      }
    }
    try {
      options.telemetryObserver?.scanReport?.(report);
      options.telemetrySummary?.({
        empty_input: report.changedFileCount === 0,
        check_ids: [
          ...new Set(
            report.checks
              .filter((check) => check.status !== "skipped")
              .map((check) => check.checkId),
          ),
        ].filter((id): id is import("../config/schema.js").CheckId =>
          TELEMETRY_CHECK_IDS.includes(
            id as import("../config/schema.js").CheckId,
          ),
        ),
        finding_count: Math.min(1_000_000, report.summary.findings.length),
      });
    } catch {
      /* Metadata observers cannot change the scan result. */
    }
    return report.exitCode;
  } catch (error) {
    if (hasAnalysisCleanupFailure(error) && !cleanupFailed) {
      cleanupFailed = true;
      io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
    }
    if (options.signal?.aborted === true) {
      return 2;
    }
    io.writeStderr("Zedbee could not complete the scan.\n");
    return 2;
  } finally {
    await close();
    try {
      await closeExecutor();
    } catch {
      if (!cleanupFailed) io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
      cleanupFailed = true;
    }
    if (options.diagnostics)
      writeCommandDiagnostics(io, {
        command: "scan",
        durationMs: performance.now() - started,
        stages,
        entries: diagnosticEntries,
        cancelled: options.signal?.aborted === true,
        cleanupFailed,
        renderingFailed,
        reportMaintenance,
        scanDiagnostics,
      });
    if (cleanupFailed) return 2;
  }
}
