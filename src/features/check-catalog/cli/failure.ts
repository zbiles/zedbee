import { cleanupFailureDetails } from "../../analysis/index.js";
import { SnapshotConstructionCleanupError } from "../../../core/git/snapshot/construction-error.js";
import {
  validateReportableSnapshotPath,
  SnapshotError,
} from "../../../core/git/snapshot/path.js";
import { metadataSizeFailure } from "../../../core/files/metadata-limit.js";
import { opaqueTemporaryReportPath } from "../../reports/index.js";
import { AnalysisSessionCleanupError } from "../../../core/git/snapshot/cleanup-failure.js";
import {
  REPOSITORY_NOT_FOUND,
  RepositoryNotFoundError,
} from "../../../core/git/repository-root.js";
import { ConfigError } from "../../../core/configuration/config-error.js";
import type { CommandIO } from "../../../shared/command/command-io.js";

function reportSnapshotConstructionFailure(
  error: SnapshotConstructionCleanupError,
  io: CommandIO,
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
  io: CommandIO,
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

export function reportChecksFailure(error: unknown, io: CommandIO): void {
  io.writeStderr("Zedbee could not describe the configured checks.\n");
  if (error instanceof SnapshotConstructionCleanupError) {
    reportSnapshotConstructionFailure(error, io);
  } else if (error instanceof AnalysisSessionCleanupError) {
    reportSessionCleanupFailure(error, io);
  } else if (error instanceof RepositoryNotFoundError) {
    io.writeStderr(REPOSITORY_NOT_FOUND);
  } else if (error instanceof ConfigError) {
    io.writeStderr(`${error.message}\n`);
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
