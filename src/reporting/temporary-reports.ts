import { LIMITS } from "../settings/limits.js";
import { createHash } from "node:crypto";
import { lstat, realpath, unlink } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { scheduleReportMaintenance } from "./temporary-report-scheduler.js";
import {
  errorCode,
  result,
  warning,
  type ReportMaintenanceWarning,
  type ReportMaintenanceDiagnostics,
  type TemporaryReportRequest,
  type TemporaryReportResult,
  type TemporaryReportStore,
  type TimedTemporaryReportStore,
  type TemporaryReportUserIdentity,
  type ScanTimingRequest,
} from "./temporary-report-common.js";
import {
  atomicReplace,
  ensureManagedDirectory,
  readBoundedRegularFile,
} from "./temporary-report-filesystem.js";
import {
  acquireLock,
  LockTimeoutError,
  releaseLock,
  type OwnedLock,
} from "./temporary-report-lock.js";
import {
  loadState,
  removeExpiredReports,
  reportTimestamp,
  rollbackReport,
  serializeState,
  STATE_FILE_NAME,
  writeUniqueReport,
  type ReportLifecycleState,
} from "./temporary-report-lifecycle.js";
export type {
  ReportMaintenanceWarningCode,
  ReportMaintenanceDiagnostics,
  ReportMaintenanceWarning,
  TemporaryReportRequest,
  TemporaryReportResult,
  TemporaryReportStore,
  TemporaryReportUserIdentity,
} from "./temporary-report-common.js";
export { syncTemporaryReportDirectory } from "./temporary-report-filesystem.js";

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

interface MaintenanceRun {
  readonly repositoryDirectory: string;
  readonly nowMs: number;
  readonly warnings: ReportMaintenanceWarning[];
  readonly diagnostics: ReportMaintenanceDiagnostics | undefined;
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

async function repositoryReportDirectory(
  temporaryRoot: string,
  repositoryRoot: string,
  userIdentity: TemporaryReportUserIdentity | undefined,
  platform: NodeJS.Platform,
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
  const { repositoryDirectory, nowMs, warnings, diagnostics } = run;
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
    const report = await writeUniqueReport(
      repositoryDirectory,
      json,
      reportKind,
      nowMs,
      warnings,
    );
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

export function createTemporaryReportStore(options?: {
  readonly temporaryRoot?: string;
  readonly userIdentity?: TemporaryReportUserIdentity;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
}): TimedTemporaryReportStore {
  const configuredTemporaryRoot = options?.temporaryRoot ?? tmpdir();
  const configuredUserIdentity = options?.userIdentity;
  const now = options?.now ?? Date.now;
  const platform = options?.platform ?? process.platform;

  async function timing<T>(
    request: ScanTimingRequest,
    action: (directory: string, nowMs: number) => Promise<T>,
  ): Promise<T | undefined> {
    if (!/^[a-f0-9]{64}$/u.test(request.scope)) return undefined;
    const warnings: ReportMaintenanceWarning[] = [];
    let lock: OwnedLock | undefined;
    try {
      const nowMs = validatedNow(request, now);
      const directory = await repositoryReportDirectory(
        configuredTemporaryRoot,
        request.repositoryRoot,
        configuredUserIdentity,
        platform,
      );
      lock = await acquireLock(directory, warnings, 0);
      return await action(directory, nowMs);
    } catch {
      return undefined;
    } finally {
      if (lock !== undefined) await releaseLock(lock, warnings).catch(() => {});
    }
  }

  return Object.freeze({
    async readTiming(request: ScanTimingRequest): Promise<number | undefined> {
      return timing(request, async (directory, nowMs) => {
        const value = JSON.parse(
          await readBoundedRegularFile(
            join(directory, ".scan-timing.json"),
            1024,
          ),
        ) as Record<string, unknown>;
        if (
          value.schemaVersion !== 1 ||
          typeof value.createdAtMs !== "number" ||
          !Number.isSafeInteger(value.createdAtMs) ||
          value.createdAtMs > nowMs ||
          typeof value.durationMs !== "number" ||
          !Number.isFinite(value.durationMs) ||
          value.durationMs < 0 ||
          value.durationMs > LIMITS.reports.timingMs
        )
          return undefined;
        if (nowMs - value.createdAtMs >= request.maxAgeMs) {
          const path = join(directory, ".scan-timing.json");
          const metadata = await lstat(path);
          if (metadata.isFile() && !metadata.isSymbolicLink())
            await unlink(path);
          return undefined;
        }
        if (value.scope !== request.scope) return undefined;
        return value.durationMs;
      });
    },
    async writeTiming(
      request: ScanTimingRequest & { readonly durationMs: number },
    ): Promise<void> {
      if (
        request.maxAgeMs === 0 ||
        !Number.isFinite(request.durationMs) ||
        request.durationMs < 0 ||
        request.durationMs > LIMITS.reports.timingMs
      )
        return;
      await timing(request, async (directory, nowMs) => {
        await atomicReplace(
          directory,
          join(directory, ".scan-timing.json"),
          JSON.stringify({
            schemaVersion: 1,
            scope: request.scope,
            createdAtMs: nowMs,
            durationMs: request.durationMs,
          }),
          [],
        );
      });
    },
    async maintain(
      request: TemporaryReportRequest,
    ): Promise<TemporaryReportResult> {
      const warnings: ReportMaintenanceWarning[] = [];
      const diagnostics = initialDiagnostics(request);
      let reportPath: string | undefined;
      let ownedLock: OwnedLock | undefined;
      let scheduledDirectory: string | undefined;
      let scheduledNow: number | undefined;
      try {
        const nowMs = validatedNow(request, now);
        const repositoryDirectory = await repositoryReportDirectory(
          configuredTemporaryRoot,
          request.repositoryRoot,
          configuredUserIdentity,
          platform,
        );
        ownedLock = await acquireLock(repositoryDirectory, warnings);
        scheduledDirectory = repositoryDirectory;
        scheduledNow = nowMs;
        const run: MaintenanceRun = {
          repositoryDirectory,
          nowMs,
          warnings,
          diagnostics,
        };
        const previousState = await loadState(
          repositoryDirectory,
          warnings,
          nowMs,
          diagnostics,
        );
        const reports = [
          ...(await removeExpiredReports(
            repositoryDirectory,
            previousState.reports,
            nowMs,
            request.maxAgeMs,
            warnings,
            diagnostics,
          )),
        ];
        if (request.json !== undefined) {
          reportPath = await writeRequestedReport(
            run,
            request.json,
            request.reportKind ?? "scan-report",
            reports,
          );
        }
        reportPath = await persistState(run, reports, reportPath);
      } catch (error) {
        warnings.push(startFailureWarning(error, request));
        reportPath = undefined;
      } finally {
        if (ownedLock !== undefined) {
          await releaseLock(ownedLock, warnings);
        }
      }
      if (scheduledDirectory !== undefined && scheduledNow !== undefined) {
        await scheduleReportMaintenance(
          dirname(scheduledDirectory),
          scheduledDirectory,
          scheduledNow,
          request.maxAgeMs,
          reportPath,
          platform,
          warnings,
        );
      }
      return result(warnings, reportPath, diagnostics);
    },
  });
}
