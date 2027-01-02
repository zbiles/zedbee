import { isFileNotFound } from "../../../../shared/path-errors.js";
import { readRegularFile } from "../../../../shared/read-regular-file.js";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { errorCode, warning, type MaintenanceRun } from "./common.js";
import { LOCK_FILE_NAME } from "./lock.js";
import { isTrackedReportName } from "./report-files.js";
import { isOrdinaryTimingFile, TIMING_FILE_NAME } from "./scan-timing.js";

export interface ReportLifecycleState {
  readonly schemaVersion: 2;
  readonly reports: readonly {
    readonly fileName: string;
    readonly createdAtMs: number;
  }[];
}

export const STATE_FILE_NAME = ".lifecycle.json";

class StateLimitError extends Error {
  readonly code = "STATE_LIMIT";
}

function hasTrackedReportName(report: unknown): boolean {
  return (
    typeof report === "object" &&
    report !== null &&
    "fileName" in report &&
    isTrackedReportName(report.fileName)
  );
}

function isCurrentState(value: Record<string, unknown>): boolean {
  const { reports } = value;
  return (
    hasOnlyKeys(value, ["schemaVersion", "reports"]) &&
    Array.isArray(reports) &&
    reports.length <= LIMITS.reports.stateReports &&
    reports.every(
      (report) =>
        typeof report === "object" &&
        report !== null &&
        hasOnlyKeys(report, ["fileName", "createdAtMs"]) &&
        hasTrackedReportName(report) &&
        Number.isSafeInteger(report.createdAtMs) &&
        report.createdAtMs >= 0,
    )
  );
}

function parseState(serialized: string): ReportLifecycleState {
  const value = JSON.parse(serialized) as Record<string, unknown> | null;
  if (
    value === null ||
    typeof value !== "object" ||
    value.schemaVersion !== 2 ||
    !isCurrentState(value)
  )
    throw new TypeError("Invalid temporary-report lifecycle state");
  const reports = value.reports as readonly { readonly fileName: string }[];
  if (
    new Set(reports.map((report) => report.fileName)).size !== reports.length
  ) {
    throw new TypeError("Duplicate temporary-report lifecycle entry");
  }
  return value as unknown as ReportLifecycleState;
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

async function recoveredState(
  { repositoryDirectory, warnings, diagnostics }: MaintenanceRun,
  error: unknown,
): Promise<ReportLifecycleState> {
  if (isFileNotFound(error)) {
    const entries = await readdir(repositoryDirectory).catch(() => undefined);
    if (
      entries !== undefined &&
      entries.includes(LOCK_FILE_NAME) &&
      entries.every(
        (entry) => entry === LOCK_FILE_NAME || entry === TIMING_FILE_NAME,
      ) &&
      (!entries.includes(TIMING_FILE_NAME) ||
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
  run: MaintenanceRun,
): Promise<ReportLifecycleState> {
  const { repositoryDirectory, diagnostics } = run;
  try {
    const parsed = parseState(
      (
        await readRegularFile(
          join(repositoryDirectory, STATE_FILE_NAME),
          LIMITS.reports.stateBytes,
        )
      ).toString("utf8"),
    );
    if (diagnostics) diagnostics.state = "loaded";
    return parsed;
  } catch (error) {
    return recoveredState(run, error);
  }
}
