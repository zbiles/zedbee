import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { scheduleReportMaintenance } from "./scheduler.js";
import {
  errorCode,
  result,
  warning,
  type ReportMaintenanceWarning,
  type ReportMaintenanceDiagnostics,
  type TemporaryReportRequest,
  type TemporaryReportResult,
  type TimedTemporaryReportStore,
  type TemporaryReportUserIdentity,
  type ScanTimingRequest,
  type MaintenanceRun,
} from "./common.js";
import { atomicReplace, ensureManagedDirectory } from "./filesystem.js";
import {
  acquireLock,
  LockTimeoutError,
  releaseLock,
  type OwnedLock,
} from "./lock.js";
import {
  loadState,
  serializeState,
  STATE_FILE_NAME,
  type ReportLifecycleState,
} from "./lifecycle-state.js";
import { removeExpiredReports } from "./expired-reports.js";
import {
  reportTimestamp,
  rollbackReport,
  writeUniqueReport,
} from "./report-files.js";
import {
  isRecordableTiming,
  readScanTiming,
  writeScanTiming,
} from "./scan-timing.js";

export type {
  ReportMaintenanceWarningCode,
  ReportMaintenanceDiagnostics,
  ReportMaintenanceWarning,
  TemporaryReportRequest,
  TemporaryReportResult,
  TemporaryReportStore,
  TemporaryReportUserIdentity,
} from "./common.js";

export { syncTemporaryReportDirectory } from "./filesystem.js";

function userNamespace(identity: TemporaryReportUserIdentity): string {
  if (Number.isSafeInteger(identity.uid) && identity.uid >= 0) {
    return `zedbee-u${identity.uid}`;
  }
  if (typeof identity.username !== "string" || identity.username.length === 0) {
    throw new TypeError("Unable to resolve temporary-report user identity");
  }
  return `zedbee-user-${createHash("sha256")
    .update(identity.username, "utf8")
    .digest("hex")
    .slice(0, 32)}`;
}

function initialDiagnostics(
  request: TemporaryReportRequest,
): ReportMaintenanceDiagnostics | undefined {
  if (
    request.diagnostics !== true ||
    !Number.isSafeInteger(request.maxAgeMs) ||
    request.maxAgeMs < 0
  ) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    protocolVersion: 2,
    effectiveMaxAgeMs: request.maxAgeMs,
    removedExpired: 0,
    alreadyMissing: 0,
    state: "unavailable",
    write: request.json === undefined ? "not-requested" : "failed",
  };
}

function validatedNow(
  request: TemporaryReportRequest,
  now: () => number,
): number {
  if (!Number.isSafeInteger(request.maxAgeMs) || request.maxAgeMs < 0) {
    throw new TypeError("Invalid temporary-report maximum age");
  }
  const nowMs = now();
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new TypeError("Invalid temporary-report clock");
  }
  return nowMs;
}

/** The settings one store applies to every request. */
interface StoreContext {
  readonly temporaryRoot: string;
  readonly userIdentity: TemporaryReportUserIdentity | undefined;
  readonly now: () => number;
  readonly platform: NodeJS.Platform;
}

async function repositoryReportDirectory(
  { temporaryRoot, userIdentity, platform }: StoreContext,
  repositoryRoot: string,
): Promise<string> {
  const [canonicalTemporaryRoot, canonicalRepositoryRoot] = await Promise.all([
    realpath(temporaryRoot),
    realpath(repositoryRoot),
  ]);
  const reportsRoot = await ensureManagedDirectory(
    canonicalTemporaryRoot,
    userNamespace(userIdentity ?? userInfo()),
    platform,
  );
  // Isolate the kernel-lock protocol from older CLI writers that only use wx.
  const repositoryHash = createHash("sha256")
    .update("zedbee-temporary-reports:kernel-lock-v2\0", "utf8")
    .update(canonicalRepositoryRoot, "utf8")
    .digest("hex")
    .slice(0, 32);
  return ensureManagedDirectory(reportsRoot, repositoryHash, platform);
}

function reportWriteFailure(error: unknown): ReportMaintenanceWarning {
  return warning(
    "TEMP_REPORT_WRITE_FAILED",
    `The temporary report could not be written (${errorCode(error)}).`,
  );
}

async function writeRequestedReport(
  run: MaintenanceRun,
  json: string,
  reportKind: "scan-report" | "fix-plan",
  reports: ReportLifecycleState["reports"][number][],
): Promise<string | undefined> {
  const { nowMs, warnings, diagnostics } = run;
  const capacityProbe: ReportLifecycleState = {
    schemaVersion: 2,
    reports: [
      ...reports,
      {
        fileName: `zedbee-${reportKind}-${reportTimestamp(nowMs)}.json`,
        createdAtMs: nowMs,
      },
    ],
  };
  try {
    serializeState(capacityProbe);
  } catch (error) {
    if (diagnostics) diagnostics.write = "capacity-refused";
    warnings.push(reportWriteFailure(error));
    return undefined;
  }
  try {
    const report = await writeUniqueReport(run, json, reportKind);
    if (diagnostics) diagnostics.write = "written";
    reports.push({
      fileName: report.fileName,
      createdAtMs: nowMs,
    });
    return report.path;
  } catch (error) {
    warnings.push(reportWriteFailure(error));
    return undefined;
  }
}

async function persistState(
  run: MaintenanceRun,
  reports: ReportLifecycleState["reports"],
  reportPath: string | undefined,
): Promise<string | undefined> {
  const { repositoryDirectory, warnings, diagnostics } = run;
  const nextState: ReportLifecycleState = {
    schemaVersion: 2,
    reports,
  };
  try {
    await atomicReplace(
      repositoryDirectory,
      join(repositoryDirectory, STATE_FILE_NAME),
      serializeState(nextState),
      warnings,
    );
    return reportPath;
  } catch (error) {
    warnings.push(
      warning(
        "TEMP_REPORT_WRITE_FAILED",
        `Temporary-report lifecycle state could not be persisted (${errorCode(error)}).`,
      ),
    );
    if (reportPath !== undefined) {
      await rollbackReport(reportPath, warnings);
      if (diagnostics) diagnostics.write = "failed";
    }
    return undefined;
  }
}

function startFailureWarning(
  error: unknown,
  request: TemporaryReportRequest,
): ReportMaintenanceWarning {
  return warning(
    error instanceof LockTimeoutError || request.json === undefined
      ? "TEMP_REPORT_CLEANUP_FAILED"
      : "TEMP_REPORT_WRITE_FAILED",
    `Temporary-report maintenance could not start (${errorCode(error)}).`,
    error instanceof LockTimeoutError ? error.path : undefined,
  );
}

/** Timing is an estimate, so a busy or unusable directory only skips it. */
async function withTimingDirectory<T>(
  context: StoreContext,
  request: ScanTimingRequest,
  action: (directory: string, nowMs: number) => Promise<T>,
): Promise<T | undefined> {
  if (!/^[a-f0-9]{64}$/u.test(request.scope)) return undefined;
  const warnings: ReportMaintenanceWarning[] = [];
  let lock: OwnedLock | undefined;
  try {
    const nowMs = validatedNow(request, context.now);
    const directory = await repositoryReportDirectory(
      context,
      request.repositoryRoot,
    );
    lock = await acquireLock(directory, warnings, 0);
    return await action(directory, nowMs);
  } catch {
    return undefined;
  } finally {
    if (lock !== undefined) await releaseLock(lock, warnings).catch(() => {});
  }
}

/** Expires old reports, writes the requested one and records both. */
async function updateReports(
  run: MaintenanceRun,
  request: TemporaryReportRequest,
): Promise<string | undefined> {
  const previousState = await loadState(run);
  const reports = [
    ...(await removeExpiredReports(
      run,
      previousState.reports,
      request.maxAgeMs,
    )),
  ];
  const reportPath =
    request.json === undefined
      ? undefined
      : await writeRequestedReport(
          run,
          request.json,
          request.reportKind ?? "scan-report",
          reports,
        );
  return persistState(run, reports, reportPath);
}

async function maintainReports(
  context: StoreContext,
  request: TemporaryReportRequest,
): Promise<TemporaryReportResult> {
  const warnings: ReportMaintenanceWarning[] = [];
  const diagnostics = initialDiagnostics(request);
  let reportPath: string | undefined;
  let ownedLock: OwnedLock | undefined;
  /** Set once the lock is held; only then is later cleanup scheduled. */
  let run: MaintenanceRun | undefined;
  try {
    const nowMs = validatedNow(request, context.now);
    const repositoryDirectory = await repositoryReportDirectory(
      context,
      request.repositoryRoot,
    );
    ownedLock = await acquireLock(repositoryDirectory, warnings);
    run = { repositoryDirectory, nowMs, warnings, diagnostics };
    reportPath = await updateReports(run, request);
  } catch (error) {
    warnings.push(startFailureWarning(error, request));
    reportPath = undefined;
  } finally {
    if (ownedLock !== undefined) {
      await releaseLock(ownedLock, warnings);
    }
  }
  if (run !== undefined) {
    await scheduleReportMaintenance({
      root: dirname(run.repositoryDirectory),
      currentDirectory: run.repositoryDirectory,
      nowMs: run.nowMs,
      maxAgeMs: request.maxAgeMs,
      reportPath,
      platform: context.platform,
      warnings,
    });
  }
  return result(warnings, reportPath, diagnostics);
}

export function createTemporaryReportStore(options?: {
  readonly temporaryRoot?: string;
  readonly userIdentity?: TemporaryReportUserIdentity;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
}): TimedTemporaryReportStore {
  const context: StoreContext = {
    temporaryRoot: options?.temporaryRoot ?? tmpdir(),
    userIdentity: options?.userIdentity,
    now: options?.now ?? Date.now,
    platform: options?.platform ?? process.platform,
  };
  return Object.freeze({
    async readTiming(request) {
      return withTimingDirectory(context, request, (directory, nowMs) =>
        readScanTiming(directory, nowMs, request),
      );
    },
    async writeTiming(request) {
      if (isRecordableTiming(request))
        await withTimingDirectory(context, request, (directory, nowMs) =>
          writeScanTiming(directory, nowMs, request),
        );
    },
    maintain: (request) => maintainReports(context, request),
  } satisfies TimedTemporaryReportStore);
}
