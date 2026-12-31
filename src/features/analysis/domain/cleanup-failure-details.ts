import { defined } from "../../../shared/defined.js";
import { validateReportableSnapshotPath } from "../../../core/git/snapshot/path.js";
import {
  type AnalysisSessionCleanupError,
  SNAPSHOT_CLEANUP_MESSAGE,
} from "../../../core/git/snapshot/cleanup-failure.js";
import { opaqueTemporaryReportPath } from "../../reports/index.js";

export interface CleanupFailureDetails {
  readonly code: "SNAPSHOT_CLEANUP_FAILED";
  readonly message: string;
  readonly remediation: string;
  readonly path?: string;
}

/** What to tell the user when a temporary snapshot could not be removed. */
export function cleanupFailureDetails(
  error: AnalysisSessionCleanupError,
): CleanupFailureDetails {
  let path: string | undefined;
  try {
    path = validateReportableSnapshotPath(error.temporaryPath ?? "");
    opaqueTemporaryReportPath(path);
  } catch {
    path = undefined;
  }
  return {
    code: "SNAPSHOT_CLEANUP_FAILED",
    message: SNAPSHOT_CLEANUP_MESSAGE,
    remediation:
      path === undefined
        ? "Inspect temporary-directory permissions and review applied changes before retrying."
        : "Review applied changes, then remove the retained temporary snapshot after confirming Zedbee has stopped.",
    ...defined({ path }),
  };
}
