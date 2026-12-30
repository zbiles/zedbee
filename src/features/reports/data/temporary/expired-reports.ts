import { isFileNotFound } from "../../../../shared/path-errors.js";
import { lstat, unlink } from "node:fs/promises";
import { errorCode, warning, type MaintenanceRun } from "./common.js";
import type { ReportLifecycleState } from "./lifecycle-state.js";
import { syncDirectoryOrWarn, trackedReportPath } from "./report-files.js";

async function removeExpiredReport(
  { repositoryDirectory, warnings, diagnostics }: MaintenanceRun,
  report: ReportLifecycleState["reports"][number],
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
    if (isFileNotFound(error)) {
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
    if (isFileNotFound(error)) {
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
  run: MaintenanceRun,
  reports: ReportLifecycleState["reports"],
  maxAgeMs: number,
): Promise<ReportLifecycleState["reports"]> {
  const retained: ReportLifecycleState["reports"][number][] = [];
  let removedAny = false;
  for (const report of reports) {
    if (run.nowMs - report.createdAtMs < maxAgeMs) {
      retained.push(report);
      continue;
    }
    const outcome = await removeExpiredReport(run, report);
    if (outcome === "retained") retained.push(report);
    else if (outcome === "removed") removedAny = true;
  }
  if (removedAny) {
    await syncDirectoryOrWarn(
      run.repositoryDirectory,
      "A removed report's directory",
      run.warnings,
    );
  }
  return retained;
}
