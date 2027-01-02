import { defined } from "../../../shared/defined.js";
import type {
  ChangeSummary,
  NetworkDisclosure,
  ScanPresentationPolicy,
  ScanReport,
} from "../../reports/index.js";
import {
  sanitizeScanSourceIdentity,
  type ScanSourceIdentity,
} from "../../analysis/index.js";
import { sanitizeCheckResult } from "../../../core/checks/results/sanitize-result.js";
import { summarizeChecks } from "../../../core/findings/summarize.js";
import type { CheckResult } from "../../../core/findings/types.js";
import type { ValidatedSnapshotPath } from "../../../core/git/snapshot/path.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import {
  type ScanFailureInput,
  SNAPSHOT_CLEANUP_MESSAGE,
} from "../../../core/git/snapshot/cleanup-failure.js";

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
      ...defined({ path: failure.path }),
      remediation: failure.remediation,
    },
  });
}

type ScanReportContextTail = Pick<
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
    ...defined({
      changeSummary: context.changeSummary,
      changedPaths: context.changedPaths,
      partlyStagedPaths: context.partlyStagedPaths,
      pythonCoverageNotice: context.pythonCoverageNotice,
    }),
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
    outcome: "incomplete",
    exitCode: 2,
    repositoryRoot: context.repositoryRoot,
    mode: source.mode,
    baseline: source.baseline,
    target: source.target,
    ...defined({ requestedBase: source.requestedBase }),
    ...scanReportContextTail(context),
    summary: summarizeChecks(results),
    checks: results,
  };
}

/** Adds what could not be read to what the checks found in everything else. */
export function withFailures(
  report: ScanReport,
  failures: readonly ScanFailureInput[],
): ScanReport {
  if (failures.length === 0) return report;
  const checks = [
    ...failures.map((item) => incompleteCheck(item, report.durationMs)),
    ...report.checks,
  ];
  return {
    ...report,
    outcome: "incomplete",
    exitCode: 2,
    summary: summarizeChecks(checks),
    checks,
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
      message: SNAPSHOT_CLEANUP_MESSAGE,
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
