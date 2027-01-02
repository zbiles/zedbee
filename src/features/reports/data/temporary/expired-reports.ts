import { isFileNotFound } from "../../../../shared/path-errors.js";
import { lstat, unlink } from "node:fs/promises";
import { errorCode, warning, type MaintenanceRun } from "./common.js";
import type { ReportLifecycleState } from "./lifecycle-state.js";
import { trackedReportPath } from "./report-files.js";

/** Whether the report is gone, so that it needs no more tracking. */
async function removeExpiredReport(
  { repositoryDirectory, warnings, diagnostics }: MaintenanceRun,
  report: ReportLifecycleState["reports"][number],
): Promise<boolean> {
  const path = trackedReportPath(repositoryDirectory, report.fileName);
  if (path === undefined) {
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        "An invalid lifecycle entry was ignored and no file was removed.",
      ),
    );
    return true;
  }
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (isFileNotFound(error)) {
      if (diagnostics) diagnostics.alreadyMissing++;
      return true;
    }
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A tracked report could not be validated and was left untouched (${errorCode(error)}).`,
      ),
    );
    return false;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        "A tracked report was not a regular file and was left untouched.",
      ),
    );
    return false;
  }
  try {
    await unlink(path);
    if (diagnostics) diagnostics.removedExpired++;
    return true;
  } catch (error) {
    if (isFileNotFound(error)) {
      if (diagnostics) diagnostics.alreadyMissing++;
      return true;
    }
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        `A validated tracked report could not be removed (${errorCode(error)}).`,
        path,
      ),
    );
    return false;
  }
}

export async function removeExpiredReports(
  run: MaintenanceRun,
  reports: ReportLifecycleState["reports"],
  maxAgeMs: number,
): Promise<ReportLifecycleState["reports"]> {
  const retained: ReportLifecycleState["reports"][number][] = [];
  for (const report of reports) {
    if (run.nowMs - report.createdAtMs < maxAgeMs) {
      retained.push(report);
      continue;
    }
    if (!(await removeExpiredReport(run, report))) retained.push(report);
  }
  return retained;
}
