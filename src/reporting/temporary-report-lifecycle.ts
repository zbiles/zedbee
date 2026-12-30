import { LIMITS } from "../settings/limits.js";
import { randomUUID } from "node:crypto";
import { link, lstat, open, readdir, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { validateTemporaryReportPath } from "./report-path.js";
import {
  errorCode,
  warning,
  type ReportMaintenanceWarning,
  type ReportMaintenanceDiagnostics,
} from "./temporary-report-common.js";
import {
  readBoundedRegularFile,
  syncTemporaryReportDirectory,
  writeSyncedAndClose,
} from "./temporary-report-filesystem.js";
import { LOCK_FILE_NAME } from "./temporary-report-lock.js";

export interface ReportLifecycleState {
  readonly schemaVersion: 2;
  readonly reports: readonly {
    readonly fileName: string;
    readonly createdAtMs: number;
  }[];
}

interface LegacyReportLifecycleState {
  readonly schemaVersion: 1;
  readonly generation: number;
  readonly reports: readonly {
    readonly fileName: string;
    readonly createdGeneration: number;
  }[];
}

type ParsedReportLifecycleState =
  ReportLifecycleState | LegacyReportLifecycleState;

export const STATE_FILE_NAME = ".lifecycle.json";
const REPORT_NAME =
  /^zedbee-(?:scan-report|fix-plan)-[0-9]{14}(?:-[0-9]+)?\.json$/u;

export function reportTimestamp(nowMs: number): string {
  const date = new Date(nowMs);
  const year = date.getFullYear();
  if (!Number.isInteger(year) || year < 0 || year > 9_999) {
    throw new TypeError("Invalid temporary-report clock");
  }
  return [
    String(year).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ].join("");
}

class StateLimitError extends Error {
  readonly code = "STATE_LIMIT";
}

export function isTrackedReportName(fileName: unknown): fileName is string {
  return (
    typeof fileName === "string" &&
    basename(fileName) === fileName &&
    REPORT_NAME.test(fileName)
  );
}

function hasTrackedReportName(report: unknown): boolean {
  return (
    typeof report === "object" &&
    report !== null &&
    "fileName" in report &&
    isTrackedReportName(report.fileName)
  );
}

function parseState(serialized: string): ParsedReportLifecycleState {
  const value = JSON.parse(serialized) as Record<string, unknown> | null;
  if (value === null || typeof value !== "object") {
    throw new TypeError("Invalid temporary-report lifecycle state");
  }
  if (value.schemaVersion === 1) {
    if (
      !hasOnlyKeys(value, ["schemaVersion", "generation", "reports"]) ||
      !Number.isSafeInteger(value.generation) ||
      (value.generation as number) < 1 ||
      (value.generation as number) >= Number.MAX_SAFE_INTEGER ||
      !Array.isArray(value.reports) ||
      value.reports.length > LIMITS.reports.stateReports ||
      value.reports.some(
        (report) =>
          typeof report !== "object" ||
          report === null ||
          !hasOnlyKeys(report, ["fileName", "createdGeneration"]) ||
          !hasTrackedReportName(report) ||
          !Number.isSafeInteger(report.createdGeneration) ||
          report.createdGeneration < 1 ||
          report.createdGeneration > (value.generation as number),
      )
    ) {
      throw new TypeError("Invalid temporary-report lifecycle state");
    }
  } else if (value.schemaVersion === 2) {
    if (
      !hasOnlyKeys(value, ["schemaVersion", "reports"]) ||
      !Array.isArray(value.reports) ||
      value.reports.length > LIMITS.reports.stateReports ||
      value.reports.some(
        (report) =>
          typeof report !== "object" ||
          report === null ||
          !hasOnlyKeys(report, ["fileName", "createdAtMs"]) ||
          !hasTrackedReportName(report) ||
          !Number.isSafeInteger(report.createdAtMs) ||
          report.createdAtMs < 0,
      )
    ) {
      throw new TypeError("Invalid temporary-report lifecycle state");
    }
  } else {
    throw new TypeError("Invalid temporary-report lifecycle state");
  }
  const reports = value.reports as readonly { readonly fileName: string }[];
  if (
    new Set(reports.map((report) => report.fileName)).size !== reports.length
  ) {
    throw new TypeError("Duplicate temporary-report lifecycle entry");
  }
  return value as unknown as ParsedReportLifecycleState;
}

export function serializeState(state: ReportLifecycleState): string {
  if (state.reports.length > LIMITS.reports.stateReports) {
    throw new StateLimitError(
      "Temporary-report lifecycle record limit reached",
    );
  }
  const serialized = `${JSON.stringify(state)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > LIMITS.reports.stateBytes) {
    throw new StateLimitError("Temporary-report lifecycle byte limit reached");
  }
  return serialized;
}

function hasOnlyKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

async function legacyReportCreatedAtMs(
  path: string | undefined,
  nowMs: number,
): Promise<number> {
  if (path === undefined) return nowMs;
  try {
    const metadata = await lstat(path);
    const mtimeMs = Math.floor(metadata.mtimeMs);
    if (
      metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      Number.isSafeInteger(mtimeMs) &&
      mtimeMs >= 0
    ) {
      return Math.min(mtimeMs, nowMs);
    }
  } catch {
    // Preserve the tracked entry with a fresh age; cleanup validates it later.
  }
  return nowMs;
}

async function migrateLegacyState(
  repositoryDirectory: string,
  parsed: LegacyReportLifecycleState,
  nowMs: number,
): Promise<ReportLifecycleState> {
  const reports = await Promise.all(
    parsed.reports.map(async (report) => ({
      fileName: report.fileName,
      createdAtMs: await legacyReportCreatedAtMs(
        trackedReportPath(repositoryDirectory, report.fileName),
        nowMs,
      ),
    })),
  );
  return { schemaVersion: 2, reports };
}

async function isOrdinaryTimingFile(directory: string): Promise<boolean> {
  try {
    const value = JSON.parse(
      await readBoundedRegularFile(join(directory, ".scan-timing.json"), 1024),
    );
    return (
      value !== null &&
      value.schemaVersion === 1 &&
      /^[a-f0-9]{64}$/u.test(value.scope) &&
      Number.isSafeInteger(value.createdAtMs) &&
      value.createdAtMs >= 0 &&
      typeof value.durationMs === "number" &&
      Number.isFinite(value.durationMs) &&
      value.durationMs >= 0 &&
      value.durationMs <= LIMITS.reports.timingMs
    );
  } catch {
    return false;
  }
}

async function recoveredState(
  repositoryDirectory: string,
  error: unknown,
  warnings: ReportMaintenanceWarning[],
  diagnostics?: ReportMaintenanceDiagnostics,
): Promise<ReportLifecycleState> {
  if (errorCode(error) === "ENOENT") {
    const entries = await readdir(repositoryDirectory).catch(() => undefined);
    if (
      entries !== undefined &&
      entries.includes(LOCK_FILE_NAME) &&
      entries.every(
        (entry) => entry === LOCK_FILE_NAME || entry === ".scan-timing.json",
      ) &&
      (!entries.includes(".scan-timing.json") ||
        (await isOrdinaryTimingFile(repositoryDirectory)))
    ) {
      if (diagnostics) diagnostics.state = "new";
      return { schemaVersion: 2, reports: [] };
    }
  }
  if (diagnostics) diagnostics.state = "recovered";
  warnings.push(
    warning(
      "TEMP_REPORT_CLEANUP_FAILED",
      `Temporary-report lifecycle state was unavailable (${errorCode(error)}); unknown entries were left untouched.`,
    ),
  );
  return { schemaVersion: 2, reports: [] };
}

export async function loadState(
  repositoryDirectory: string,
  warnings: ReportMaintenanceWarning[],
  nowMs: number,
  diagnostics?: ReportMaintenanceDiagnostics,
): Promise<ReportLifecycleState> {
  try {
    const parsed = parseState(
      await readBoundedRegularFile(
        join(repositoryDirectory, STATE_FILE_NAME),
        LIMITS.reports.stateBytes,
      ),
    );
    if (parsed.schemaVersion === 2) {
      if (diagnostics) diagnostics.state = "loaded";
      return parsed;
    }
    if (diagnostics) diagnostics.state = "migrated";
    return await migrateLegacyState(repositoryDirectory, parsed, nowMs);
  } catch (error) {
    return recoveredState(repositoryDirectory, error, warnings, diagnostics);
  }
}

async function syncDirectoryOrWarn(
  directory: string,
  subject: string,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  try {
    await syncTemporaryReportDirectory(directory);
  } catch (error) {
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `${subject} could not be synchronized (${errorCode(error)}).`,
      ),
    );
  }
}

export async function rollbackReport(
  reportPath: string,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  try {
    const metadata = await lstat(reportPath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      warnings.push(
        warning(
          "TEMP_REPORT_CLEANUP_FAILED",
          "A newly written report changed type and was left untouched.",
        ),
      );
      return;
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A newly written report could not be validated for rollback (${errorCode(error)}).`,
      ),
    );
    return;
  }
  try {
    await unlink(reportPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A newly written report could not be rolled back (${errorCode(error)}).`,
        reportPath,
      ),
    );
    return;
  }
  await syncDirectoryOrWarn(
    dirname(reportPath),
    "A rolled-back report's directory",
    warnings,
  );
}

export async function writeUniqueReport(
  repositoryDirectory: string,
  json: string,
  reportKind: "scan-report" | "fix-plan",
  nowMs: number,
  warnings: ReportMaintenanceWarning[],
): Promise<{ readonly fileName: string; readonly path: string }> {
  const temporary = join(repositoryDirectory, `.report-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  let publishedPath: string | undefined;
  let cleanupAttempted = false;
  try {
    await writeSyncedAndClose(
      handle,
      json,
      "A report temporary file",
      warnings,
    );

    const stem = `zedbee-${reportKind}-${reportTimestamp(nowMs)}`;
    for (let attempt = 0; attempt < LIMITS.reports.stateReports; attempt += 1) {
      const fileName = `${stem}${attempt === 0 ? "" : `-${attempt + 1}`}.json`;
      const path = trackedReportPath(repositoryDirectory, fileName);
      if (path === undefined) {
        throw new TypeError("Invalid generated report name");
      }
      validateTemporaryReportPath(path);
      try {
        await link(temporary, path);
      } catch (error) {
        if (errorCode(error) === "EEXIST") continue;
        throw error;
      }
      publishedPath = path;
      await syncTemporaryReportDirectory(repositoryDirectory);
      cleanupAttempted = true;
      await removeReportTemporary(temporary, repositoryDirectory, warnings);
      return { fileName, path };
    }
    throw new Error("Unable to allocate a unique temporary-report name");
  } catch (error) {
    if (publishedPath !== undefined) {
      await rollbackReport(publishedPath, warnings);
    }
    throw error;
  } finally {
    if (!cleanupAttempted) {
      await removeReportTemporary(temporary, repositoryDirectory, warnings);
    }
  }
}

async function removeReportTemporary(
  temporary: string,
  repositoryDirectory: string,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  try {
    await unlink(temporary);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      warnings.push(
        warning(
          "TEMP_REPORT_CLEANUP_FAILED",
          `A report temporary file could not be removed (${errorCode(error)}).`,
        ),
      );
    }
    return;
  }
  await syncDirectoryOrWarn(
    repositoryDirectory,
    "A report temporary-file removal",
    warnings,
  );
}

function trackedReportPath(
  repositoryDirectory: string,
  fileName: string,
): string | undefined {
  if (!isTrackedReportName(fileName)) {
    return undefined;
  }
  const path = resolve(repositoryDirectory, fileName);
  return dirname(path) === repositoryDirectory ? path : undefined;
}

async function removeExpiredReport(
  repositoryDirectory: string,
  report: ReportLifecycleState["reports"][number],
  warnings: ReportMaintenanceWarning[],
  diagnostics?: ReportMaintenanceDiagnostics,
): Promise<"removed" | "retained" | "dropped"> {
  const path = trackedReportPath(repositoryDirectory, report.fileName);
  if (path === undefined) {
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        "An invalid lifecycle entry was ignored and no file was removed.",
      ),
    );
    return "dropped";
  }
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      if (diagnostics) diagnostics.alreadyMissing++;
      return "dropped";
    }
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A tracked report could not be validated and was left untouched (${errorCode(error)}).`,
      ),
    );
    return "retained";
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        "A tracked report was not a regular file and was left untouched.",
      ),
    );
    return "retained";
  }
  try {
    await unlink(path);
    if (diagnostics) diagnostics.removedExpired++;
    return "removed";
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      if (diagnostics) diagnostics.alreadyMissing++;
      return "dropped";
    }
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A validated tracked report could not be removed (${errorCode(error)}).`,
        path,
      ),
    );
    return "retained";
  }
}

export async function removeExpiredReports(
  repositoryDirectory: string,
  reports: ReportLifecycleState["reports"],
  nowMs: number,
  maxAgeMs: number,
  warnings: ReportMaintenanceWarning[],
  diagnostics?: ReportMaintenanceDiagnostics,
): Promise<ReportLifecycleState["reports"]> {
  const retained: ReportLifecycleState["reports"][number][] = [];
  let removedAny = false;
  for (const report of reports) {
    if (nowMs - report.createdAtMs < maxAgeMs) {
      retained.push(report);
      continue;
    }
    const outcome = await removeExpiredReport(
      repositoryDirectory,
      report,
      warnings,
      diagnostics,
    );
    if (outcome === "retained") retained.push(report);
    else if (outcome === "removed") removedAny = true;
  }
  if (removedAny) {
    await syncDirectoryOrWarn(
      repositoryDirectory,
      "A removed report's directory",
      warnings,
    );
  }
  return retained;
}
