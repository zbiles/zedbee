import { createHash } from "node:crypto";
import { parseTemporaryReportMaxAge } from "../../configuration/report-age.js";
import { ZEDBEE_VERSION } from "../../shared/package-version.js";
import { localScanDiagnostics } from "../../performance/local-scan-diagnostics.js";
import { coldScanReference } from "../../reports/sections/cold-scan-reference.js";
import type { RunScanOptions } from "../../scan/run-scan-options.js";
import { TELEMETRY_CHECK_IDS } from "../../telemetry/schema.js";
import type { PreparedScanRun, ScanCommandIO } from "./run.js";

type ScanObserver<
  Name extends "onPerformanceSummary" | "onConfigurationSummary" | "onEvent",
> = Parameters<NonNullable<RunScanOptions[Name]>>[0];

function writeGitSoftTimeoutWarning(io: ScanCommandIO): void {
  io.writeStderr(
    "GIT SOFT TIMEOUT\nA Git command is still running after resources.git.softTimeout. Zedbee is waiting for it to finish.\n",
  );
}

/** Looks up how long a similar scan took and tells an interactive user. */
async function recordTimingScope(
  run: PreparedScanRun,
  scope: string,
  maxAge: string,
): Promise<void> {
  try {
    run.timingRequest = {
      repositoryRoot: run.repositoryRoot,
      maxAgeMs: parseTemporaryReportMaxAge(maxAge),
      scope: createHash("sha256")
        .update(
          JSON.stringify({
            scope,
            version: ZEDBEE_VERSION,
            service: run.options.service ?? true,
            trust: run.options.projectPrettierTrust === true,
          }),
        )
        .digest("hex"),
    };
    const previous = await run.dependencies.readScanTiming?.(run.timingRequest);
    if (previous !== undefined && previous >= 3000) {
      if (run.compactRebase) return;
      if (run.format === "ink")
        run.session?.update({
          type: "scan-timing-history",
          checkId: "zedbee",
          target: ".",
          timestamp: performance.now(),
          durationMs: previous,
        });
      else
        run.io.writeStderr(
          `A similar previous scan took about ${Math.round(previous / 1000)}s; this scan may differ.\n`,
        );
    }
  } catch {
    run.timingRequest = undefined;
  }
}

function recordPerformanceSummary(
  run: PreparedScanRun,
  summary: ScanObserver<"onPerformanceSummary">,
): void {
  run.scanDiagnostics = localScanDiagnostics({
    schemaVersion: 1,
    scope: "scan-run",
    swarmVersion: ZEDBEE_VERSION,
    performance: summary,
  });
  run.options.telemetryObserver?.performanceSummary?.(summary);
}

function reportConfigurationSummary(
  run: PreparedScanRun,
  summary: ScanObserver<"onConfigurationSummary">,
): void {
  try {
    run.options.telemetrySummary?.({
      profile: summary.profile,
      enabled_check_ids: summary.enabledCheckIds.filter((id) =>
        TELEMETRY_CHECK_IDS.includes(id),
      ),
    });
  } catch {
    // Metadata observers cannot change the scan result.
  }
}

function handleScanEvent(
  run: PreparedScanRun,
  event: ScanObserver<"onEvent">,
): void {
  // Event observers must never change the analyzer outcome.
  try {
    run.textProgress?.update(event);
    if (!run.compactRebase && event.type === "scan-cold-reference") {
      if (run.format === "text")
        run.io.writeStderr(coldScanReference(event.workload) + "\n");
    }
    if (run.format === "ink" && !run.renderingFailed)
      run.session?.update(event);
    else if (event.type === "git-soft-timeout")
      writeGitSoftTimeoutWarning(run.io);
  } catch {
    if (run.format === "ink") run.renderingFailed = true;
  }
}

export function runScanOptions(run: PreparedScanRun): RunScanOptions {
  return {
    executor: run.executor,
    repositoryRoot: run.repositoryRoot,
    ...(run.options.format === "auto" &&
    (run.format === "text" || run.format === "ink")
      ? { showColdScanReference: true }
      : {}),
    ...(run.options.format === "auto" &&
    (run.format === "text" || run.format === "ink") &&
    run.options.cache !== false &&
    run.options.executor === undefined &&
    run.options.baseRef === undefined &&
    run.options.merge !== true
      ? {
          onTimingScope: (scope: string, maxAge: string) =>
            recordTimingScope(run, scope, maxAge),
        }
      : {}),
    ...(run.options.baseRef === undefined || run.options.merge === true
      ? {
          merge:
            run.options.merge === true
              ? ("required" as const)
              : ("auto" as const),
          mergeEnvironment: run.io.env,
        }
      : {}),
    reportingSurface: run.format,
    ...(run.options.cache === false ? { cache: false as const } : {}),
    ...(run.options.workingTree === true ? { workingTree: true } : {}),
    ...(run.options.baseRef === undefined
      ? {}
      : { baseRef: run.options.baseRef }),
    ...(run.options.sourceExcerpts === undefined
      ? {}
      : { sourceExcerpts: run.options.sourceExcerpts }),
    ...(run.configPath === undefined ? {} : { configPath: run.configPath }),
    ...(run.options.diagnosticMessages === undefined
      ? {}
      : { diagnosticMessages: run.options.diagnosticMessages }),
    ...(run.options.signal === undefined ? {} : { signal: run.options.signal }),
    ...(run.options.timeout === undefined
      ? {}
      : { timeout: run.options.timeout }),
    ...(run.options.noTimeout ? { noTimeout: true } : {}),
    ...(run.options.projectPrettierTrust === true
      ? { projectPrettierTrust: true }
      : {}),
    onPerformanceSummary: (summary) => recordPerformanceSummary(run, summary),
    onConfigurationSummary: (summary) =>
      reportConfigurationSummary(run, summary),
    onEvent: (event) => handleScanEvent(run, event),
  };
}
