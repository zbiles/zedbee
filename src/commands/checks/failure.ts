import { cleanupFailureDetails } from "../../fixes/presentation.js";
import { SnapshotConstructionCleanupError } from "../../git/snapshot/construction-error.js";
import {
  validateReportableSnapshotPath,
  SnapshotError,
} from "../../git/snapshot/path.js";
import { metadataSizeFailure } from "../../project/metadata-limit.js";
import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import { AnalysisSessionCleanupError } from "../../scan/cleanup-failure.js";
import type { ChecksCommandIO } from "./command.js";

function reportSnapshotConstructionFailure(
  error: SnapshotConstructionCleanupError,
  io: ChecksCommandIO,
): void {
  io.writeStderr(
    "Zedbee snapshot construction and cleanup both failed. Check temporary-directory permissions before retrying.\n",
  );
  try {
    const path = validateReportableSnapshotPath(error.temporaryPath ?? "");
    io.writeStderr(`Retained snapshot: ${opaqueTemporaryReportPath(path)}\n`);
  } catch {
    // Only report a path which can still be verified as managed.
  }
}

function reportSessionCleanupFailure(
  error: AnalysisSessionCleanupError,
  io: ChecksCommandIO,
): void {
  if (error.primaryFailure !== undefined) {
    io.writeStderr(`${error.primaryFailure.message}\n`);
    if (error.primaryFailure.path !== undefined)
      io.writeStderr(`Path: ${error.primaryFailure.path}\n`);
    io.writeStderr(`${error.primaryFailure.remediation}\n`);
  }
  const details = cleanupFailureDetails(error);
  io.writeStderr(`${details.message}\n`);
  if (details.path !== undefined)
    io.writeStderr(
      `Retained snapshot: ${opaqueTemporaryReportPath(details.path)}\n`,
    );
  io.writeStderr("Check temporary-directory permissions before retrying.\n");
}

export function reportChecksFailure(error: unknown, io: ChecksCommandIO): void {
  io.writeStderr("Zedbee could not describe the configured checks.\n");
  if (error instanceof SnapshotConstructionCleanupError) {
    reportSnapshotConstructionFailure(error, io);
  } else if (error instanceof AnalysisSessionCleanupError) {
    reportSessionCleanupFailure(error, io);
  } else if (error instanceof SnapshotError) {
    io.writeStderr(
      `Snapshot operation failed (${error.code}). Check the selected index and temporary-directory permissions.\n`,
    );
  } else {
    const sizeFailure = metadataSizeFailure(error);
    if (sizeFailure !== undefined) {
      io.writeStderr(`${sizeFailure.message}\n`);
      if (sizeFailure.path !== undefined)
        io.writeStderr(`Path: ${sizeFailure.path}\n`);
      io.writeStderr(`${sizeFailure.remediation}\n`);
    }
  }
}
