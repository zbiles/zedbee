import { ConfigError } from "../../../core/configuration/config-error.js";
import { RepositoryInspectionError } from "../../../core/files/inspection-error.js";
import { metadataSizeFailure } from "../../../core/files/metadata-limit.js";
import { GitCommandError } from "../../../core/git/errors.js";
import type { ScanFailureInput } from "../../../core/git/snapshot/cleanup-failure.js";
import { SnapshotError } from "../../../core/git/snapshot/path.js";
import { type ActiveScanPhase, phaseFailure } from "./analysis-failure.js";

function failedPhase(error: unknown): ActiveScanPhase | undefined {
  if (error instanceof ConfigError) return "configuration";
  if (error instanceof SnapshotError) return "snapshot-construction";
  if (error instanceof GitCommandError) return "change-discovery";
  return error instanceof RepositoryInspectionError ||
    metadataSizeFailure(error) !== undefined
    ? "target-inspection"
    : undefined;
}

/**
 * Why a command other than a scan could not read the staged files, in the words
 * a scan would use. Undefined when the cause is not one Zedbee knows.
 */
export function stagedFilesFailure(
  error: unknown,
): ScanFailureInput | undefined {
  const phase = failedPhase(error);
  return phase === undefined ? undefined : phaseFailure(error, phase, "index");
}
