import type { ChangeSummary } from "./change-summary.js";
import { sanitizeCheckResult } from "../checks/results/sanitize-result.js";
import { summarizeChecks } from "../findings/summarize.js";
import type { CheckResult } from "../findings/types.js";
import type { ValidatedSnapshotPath } from "../git/snapshot/path.js";
import type {
  NetworkDisclosure,
  ScanPresentationPolicy,
  ScanReport,
} from "./report.js";
import type { PathExclusion } from "../configuration/resolved-config.js";
import {
  sanitizeScanSourceIdentity,
  type ScanSourceIdentity,
} from "./source-mode.js";

export interface ScanFailureInput {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly remediation: string;
}

export interface ScanReportContext {
  readonly repositoryRoot: string;
  readonly source: ScanSourceIdentity;
  readonly changedFileCount: number | null;
  readonly changeSummary?: ChangeSummary;
  readonly changedPaths?: readonly string[];
  readonly partlyStagedPaths?: readonly string[];
  readonly pythonCoverageNotice?: { readonly fileCount: number };
  readonly startedAt: string;
  readonly durationMs: number;
  readonly configuredPathExclusions: readonly PathExclusion[];
  readonly appliedPathExclusions: readonly PathExclusion[];
  readonly networkDisclosures: readonly NetworkDisclosure[];
  readonly presentationPolicy: ScanPresentationPolicy;
}

function incompleteCheck(
  failure: ScanFailureInput,
  durationMs: number,
): CheckResult {
  return sanitizeCheckResult({
    checkId: "zedbee",
    status: "incomplete",
    durationMs,
    findings: [],
    error: {
      code: failure.code,
      message: failure.message,
      ...(failure.path === undefined ? {} : { path: failure.path }),
      remediation: failure.remediation,
    },
  });
}

export type ScanReportContextTail = Pick<
  ScanReport,
  | "changedFileCount"
  | "changeSummary"
  | "changedPaths"
  | "partlyStagedPaths"
  | "pythonCoverageNotice"
  | "startedAt"
  | "durationMs"
  | "configuredPathExclusions"
  | "appliedPathExclusions"
  | "networkDisclosures"
  | "presentationPolicy"
>;

export function scanReportContextTail(
  context: ScanReportContext,
): ScanReportContextTail {
  return {
    changedFileCount: context.changedFileCount,
    ...(context.changeSummary === undefined
      ? {}
      : { changeSummary: context.changeSummary }),
    ...(context.changedPaths === undefined
      ? {}
      : { changedPaths: context.changedPaths }),
    ...(context.partlyStagedPaths === undefined
      ? {}
      : { partlyStagedPaths: context.partlyStagedPaths }),
    ...(context.pythonCoverageNotice === undefined
      ? {}
      : { pythonCoverageNotice: context.pythonCoverageNotice }),
    startedAt: context.startedAt,
    durationMs: context.durationMs,
    configuredPathExclusions: context.configuredPathExclusions,
    appliedPathExclusions: context.appliedPathExclusions,
    networkDisclosures: context.networkDisclosures,
    presentationPolicy: context.presentationPolicy,
  };
}

export function createIncompleteReport(
  context: ScanReportContext,
  failure: ScanFailureInput | readonly ScanFailureInput[],
): ScanReport {
  const source = sanitizeScanSourceIdentity(context.source);
  const failures: readonly ScanFailureInput[] =
    "code" in failure ? [failure] : failure;
  const results = failures.map((item) =>
    incompleteCheck(item, context.durationMs),
  );
  return {
    schemaVersion: 1,
    outcome: "incomplete",
    exitCode: 2,
    repositoryRoot: context.repositoryRoot,
    mode: source.mode,
    baseline: source.baseline,
    target: source.target,
    ...(source.requestedBase === undefined
      ? {}
      : { requestedBase: source.requestedBase }),
    ...scanReportContextTail(context),
    summary: summarizeChecks(results),
    checks: results,
  };
}

function appendCleanupFailure(
  report: ScanReport,
  durationMs: number,
  failure: Readonly<{ message: string; remediation: string }>,
  snapshotRoot?: ValidatedSnapshotPath,
): ScanReport {
  const cleanupResult = sanitizeCheckResult(
    {
      checkId: "zedbee",
      status: "incomplete",
      durationMs,
      findings: [],
      error: {
        code: "SNAPSHOT_CLEANUP_FAILED",
        message: failure.message,
        remediation: failure.remediation,
      },
    },
    snapshotRoot === undefined ? {} : { temporaryPath: snapshotRoot },
  );
  const checks = [...report.checks, cleanupResult];
  return {
    ...report,
    outcome: "incomplete",
    exitCode: 2,
    durationMs,
    summary: summarizeChecks(checks),
    checks,
  };
}

export function withCleanupFailure(
  report: ScanReport,
  snapshotRoot: ValidatedSnapshotPath,
  durationMs: number,
): ScanReport {
  return appendCleanupFailure(
    report,
    durationMs,
    {
      message: "Zedbee could not remove its temporary snapshot.",
      remediation:
        "Inspect and remove the listed Zedbee snapshot, then verify temporary-directory permissions or locks. A persistent filesystem or path-identity problem can cause later cleanups to fail and leave additional snapshots.",
    },
    snapshotRoot,
  );
}

export function withUnreportableCleanupFailure(
  report: ScanReport,
  durationMs: number,
): ScanReport {
  return appendCleanupFailure(report, durationMs, {
    message:
      "Zedbee could not remove its temporary scan files or safely identify the remaining directory.",
    remediation:
      "Inspect the OS temporary directory for zedbee-snapshot-* and zedbee-selection-* directories and remove stale Zedbee scan files, then verify temporary-directory permissions or locks. A persistent filesystem or path-identity problem can cause later cleanups to fail and leave additional scan files.",
  });
}
