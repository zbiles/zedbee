import { defined } from "../../shared/defined.js";
import { createHash } from "node:crypto";
import { parseTemporaryReportMaxAge } from "../../configuration/report-age.js";
import { ZEDBEE_VERSION } from "../../shared/package-version.js";
import { localScanDiagnostics } from "../../performance/local-scan-diagnostics.js";
import { coldScanReference } from "../../reports/sections/cold-scan-reference.js";
import type { RunScanOptions } from "../../scan/run-scan.js";
import { TELEMETRY_CHECK_IDS } from "../../telemetry/schema.js";
import type { PreparedScanRun } from "./run.js";
import type { CommandIO } from "../shared/command-io.js";

type ScanObserver<
  Name extends "onPerformanceSummary" | "onConfigurationSummary" | "onEvent",
> = Parameters<NonNullable<RunScanOptions[Name]>>[0];

function writeGitSoftTimeoutWarning(io: CommandIO): void {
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

const EXCERPT_OVERRIDES = { include: "include", omit: "exclude" } as const;

export function runScanOptions(run: PreparedScanRun): RunScanOptions {
  const { options, format } = run;
  const automatic =
    options.format === "auto" && (format === "text" || format === "ink");
  const staged = options.baseRef === undefined && options.merge !== true;
  const remembersTiming =
    automatic &&
    staged &&
    options.cache !== false &&
    options.executor === undefined;
  return defined({
    executor: run.executor,
    repositoryRoot: run.repositoryRoot,
    configPath: run.configPath,
    reportingSurface: format,
    baseRef: options.baseRef,
    ...(options.baseRef === undefined || options.merge === true
      ? {
          merge: options.merge === true ? ("required" as const) : "auto",
          mergeEnvironment: run.io.env,
        }
      : {}),
    workingTree: options.workingTree,
    cache: options.cache,
    sourceExcerpts:
      options.source === undefined
        ? undefined
        : EXCERPT_OVERRIDES[options.source],
    diagnosticMessages: options.messages,
    ...(options.timeout === "off"
      ? { noTimeout: true }
      : { timeout: options.timeout }),
    projectPrettierTrust: options.projectPrettierTrust,
    signal: options.signal,
    showColdScanReference: automatic ? true : undefined,
    onTimingScope: remembersTiming
      ? (scope: string, maxAge: string) => recordTimingScope(run, scope, maxAge)
      : undefined,
    onPerformanceSummary: (summary) => recordPerformanceSummary(run, summary),
    onConfigurationSummary: (summary) =>
      reportConfigurationSummary(run, summary),
    onEvent: (event) => handleScanEvent(run, event),
  } satisfies { [K in keyof RunScanOptions]: RunScanOptions[K] | undefined });
}
