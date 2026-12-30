import { isFileNotFound } from "../../../../shared/path-errors.js";
import { randomUUID } from "node:crypto";
import { link, lstat, open, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { validateTemporaryReportPath } from "../report-path.js";
import {
  errorCode,
  warning,
  type MaintenanceRun,
  type ReportMaintenanceWarning,
} from "./common.js";
import {
  syncTemporaryReportDirectory,
  writeSyncedAndClose,
} from "./filesystem.js";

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

export function isTrackedReportName(fileName: unknown): fileName is string {
  return (
    typeof fileName === "string" &&
    basename(fileName) === fileName &&
    REPORT_NAME.test(fileName)
  );
}

export async function syncDirectoryOrWarn(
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
    if (isFileNotFound(error)) return;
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
    if (isFileNotFound(error)) return;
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
  { repositoryDirectory, nowMs, warnings }: MaintenanceRun,
  json: string,
  reportKind: "scan-report" | "fix-plan",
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
    if (!isFileNotFound(error)) {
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

export function trackedReportPath(
  repositoryDirectory: string,
  fileName: string,
): string | undefined {
  if (!isTrackedReportName(fileName)) {
    return undefined;
  }
  const path = resolve(repositoryDirectory, fileName);
  return dirname(path) === repositoryDirectory ? path : undefined;
}
