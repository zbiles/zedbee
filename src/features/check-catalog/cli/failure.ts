import {
  cleanupFailureDetails,
  stagedFilesFailure,
} from "../../analysis/index.js";
import { SnapshotConstructionCleanupError } from "../../../core/git/snapshot/construction-error.js";
import { validateReportableSnapshotPath } from "../../../core/git/snapshot/path.js";
import { opaqueTemporaryReportPath } from "../../reports/index.js";
import {
  AnalysisSessionCleanupError,
  type ScanFailureInput,
} from "../../../core/git/snapshot/cleanup-failure.js";
import {
  REPOSITORY_NOT_FOUND,
  RepositoryNotFoundError,
} from "../../../core/git/repository-root.js";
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
  if (error.primaryFailure !== undefined)
    reportFailure(error.primaryFailure, io);
  const details = cleanupFailureDetails(error);
  io.writeStderr(`${details.message}\n`);
  if (details.path !== undefined)
    io.writeStderr(
      `Retained snapshot: ${opaqueTemporaryReportPath(details.path)}\n`,
    );
  io.writeStderr("Check temporary-directory permissions before retrying.\n");
}

function reportFailure(failure: ScanFailureInput, io: CommandIO): void {
  io.writeStderr(`${failure.message}\n`);
  if (failure.path !== undefined) io.writeStderr(`Path: ${failure.path}\n`);
  io.writeStderr(`${failure.remediation}\n`);
}

export function reportChecksFailure(error: unknown, io: CommandIO): void {
  io.writeStderr("Zedbee could not describe the configured checks.\n");
  if (error instanceof SnapshotConstructionCleanupError) {
    reportSnapshotConstructionFailure(error, io);
  } else if (error instanceof AnalysisSessionCleanupError) {
    reportSessionCleanupFailure(error, io);
  } else if (error instanceof RepositoryNotFoundError) {
    io.writeStderr(REPOSITORY_NOT_FOUND);
  } else {
    const failure = stagedFilesFailure(error);
    if (failure !== undefined) reportFailure(failure, io);
  }
}
