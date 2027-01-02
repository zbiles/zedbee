import { basename } from "node:path";
import type { ScanMode } from "#src/core/catalog/scan-mode.js";
import { ConfigError } from "#src/core/configuration/config-error.js";
import {
  BaseComparisonError,
  type BaseComparisonErrorCode,
} from "../data/base.js";
import { WorkingTreeCaptureError } from "../data/working-tree.js";
import { GitResourcePolicyError } from "#src/core/git/resource-policy.js";
import { GitCommandError } from "#src/core/git/errors.js";
import { ServiceUnavailableError } from "#src/core/platform/service-unavailable.js";
import {
  SnapshotError,
  SnapshotFileNameError,
  SnapshotNameClashError,
} from "#src/core/git/snapshot/path.js";
import { metadataSizeFailure } from "#src/core/files/metadata-limit.js";
import {
  type InspectionFailureReason,
  RepositoryInspectionError,
} from "#src/core/files/inspection-error.js";
import { normalizeRepositoryRelativePath } from "#src/shared/repository-path.js";
import type { ScanFailureInput } from "#src/core/git/snapshot/cleanup-failure.js";

export type ActiveScanPhase =
  | "configuration"
  | "change-discovery"
  | "baseline-resolution"
  | "snapshot-construction"
  | "baseline-inspection"
  | "target-inspection"
  | "dispatch"
  | "policy-evaluation";

const PHASE_FAILURES = {
  configuration: {
    code: "CONFIGURATION_FAILED",
    message: "Zedbee could not load the configuration.",
    remediation: "Check the Zedbee configuration and try again.",
  },
  "change-discovery": {
    code: "CHANGE_DISCOVERY_FAILED",
    message: "Zedbee could not read the staged changes.",
    remediation: "Resolve the Git index problem and try again.",
  },
  "baseline-resolution": {
    code: "BASELINE_RESOLUTION_FAILED",
    message: "Zedbee could not resolve the repository baseline.",
    remediation: "Check the Git repository state and try again.",
  },
  "snapshot-construction": {
    code: "SNAPSHOT_CONSTRUCTION_FAILED",
    message: "Zedbee could not construct the staged snapshots.",
    remediation:
      "Check the Git index and temporary-directory permissions, then retry.",
  },
  "baseline-inspection": {
    code: "BASELINE_INSPECTION_FAILED",
    message: "Zedbee could not inspect the baseline snapshot.",
    remediation: "Check the baseline repository metadata and try again.",
  },
  "target-inspection": {
    code: "TARGET_INSPECTION_FAILED",
    message: "Zedbee could not inspect the staged snapshot.",
    remediation: "Check the staged repository metadata and try again.",
  },
  dispatch: {
    code: "CHECK_DISPATCH_FAILED",
    message: "Zedbee could not dispatch the configured checks.",
    remediation: "Review the check diagnostics, run zedbee doctor, and retry.",
  },
  "policy-evaluation": {
    code: "POLICY_EVALUATION_FAILED",
    message: "Zedbee could not evaluate the scan policy.",
    remediation: "Check the Zedbee policy configuration and retry.",
  },
} as const satisfies Readonly<Record<ActiveScanPhase, ScanFailureInput>>;

const SERVICE_FAILURE: ScanFailureInput = {
  ...PHASE_FAILURES.dispatch,
  message: "Zedbee could not start or reach its background analyzer service.",
  remediation:
    "Retry with --no-service to check without it. If this keeps happening, run zedbee service stop, and make sure other users cannot change the system temporary directory.",
};

const BASE_COMPARISON_FAILURES: Readonly<
  Record<BaseComparisonErrorCode, ScanFailureInput>
> = {
  BASE_REF_INVALID: {
    code: "BASE_REF_INVALID",
    message: "Zedbee refused an invalid requested base ref.",
    remediation:
      "Choose a non-empty display-safe base ref that does not begin with '-', then retry.",
  },
  BASE_REF_UNAVAILABLE: {
    code: "BASE_REF_UNAVAILABLE",
    message: "Zedbee could not resolve the requested base ref locally.",
    remediation:
      "Fetch the requested base ref or choose one available locally, then retry.",
  },
  TARGET_COMMIT_UNAVAILABLE: {
    code: "TARGET_COMMIT_UNAVAILABLE",
    message: "Zedbee could not resolve the target commit.",
    remediation: "Check out or create a valid target commit, then retry.",
  },
  MERGE_BASE_UNAVAILABLE: {
    code: "MERGE_BASE_UNAVAILABLE",
    message: "Zedbee could not find a merge base for the selected revisions.",
    remediation:
      "Fetch enough local history for both revisions or choose a base with shared history, then retry.",
  },
  REVISION_OUTPUT_INVALID: {
    code: "REVISION_OUTPUT_INVALID",
    message: "Zedbee received invalid revision data from Git.",
    remediation:
      "Verify the local Git repository and Git executable, then retry.",
  },
};

const WORKING_TREE_CAPTURE_FAILURE: ScanFailureInput = {
  code: "WORKING_TREE_CAPTURE_FAILED",
  message: "Zedbee could not read the working-tree changes.",
  remediation:
    "Check that every changed file is readable and not being rewritten, then retry. The Git index was not changed.",
};

const WORKING_TREE_PHASE_FAILURES: Partial<
  Record<ActiveScanPhase, ScanFailureInput>
> = {
  "change-discovery": {
    code: "CHANGE_DISCOVERY_FAILED",
    message: "Zedbee could not read the working-tree changes.",
    remediation: "Check the Git repository state and try again.",
  },
  "snapshot-construction": {
    code: "SNAPSHOT_CONSTRUCTION_FAILED",
    message: "Zedbee could not construct the working-tree snapshots.",
    remediation:
      "Check the Git repository and temporary-directory permissions, then retry.",
  },
  "target-inspection": {
    code: "TARGET_INSPECTION_FAILED",
    message: "Zedbee could not inspect the working-tree snapshot.",
    remediation: "Check the changed repository metadata and try again.",
  },
};

function sourcePhaseFailure(
  phase: ActiveScanPhase,
  mode: ScanMode,
): ScanFailureInput {
  if (mode === "index") return PHASE_FAILURES[phase];
  if (mode === "worktree")
    return WORKING_TREE_PHASE_FAILURES[phase] ?? PHASE_FAILURES[phase];
  if (phase === "change-discovery") {
    return {
      code: "CHANGE_DISCOVERY_FAILED",
      message: "Zedbee could not read the committed changes.",
      remediation:
        "Verify the selected commits and local Git objects, then retry. In a partial clone, first run git fetch --refetch --no-filter to get the files it left out.",
    };
  }
  if (phase === "snapshot-construction") {
    return {
      code: "SNAPSHOT_CONSTRUCTION_FAILED",
      message: "Zedbee could not construct the committed snapshots.",
      remediation:
        "Verify the selected commits, local Git objects, and temporary-directory permissions, then retry. In a partial clone, first run git fetch --refetch --no-filter to get the files it left out.",
    };
  }
  if (phase === "target-inspection") {
    return {
      code: "TARGET_INSPECTION_FAILED",
      message: "Zedbee could not inspect the committed target snapshot.",
      remediation:
        "Check the committed target repository metadata and try again.",
    };
  }
  return PHASE_FAILURES[phase];
}

const INSPECTION_FAILURE_DETAILS = {
  "external-symlink": "A required symbolic link points outside the snapshot.",
  "excluded-symlink":
    "A required symbolic link points into an excluded snapshot directory.",
  "unresolved-symlink":
    "A required symbolic link has no resolvable target in the snapshot.",
  "invalid-json": "This file is not valid JSON.",
  "invalid-yaml": "This file is not valid YAML.",
  "invalid-value": "This file has a field with the wrong kind of value.",
} as const satisfies Readonly<Record<InspectionFailureReason, string>>;

/** What makes a corrected file part of the next scan. */
const RECORD_FIX: Readonly<Record<ScanMode, string>> = {
  index: ", stage it,",
  worktree: "",
  base: ", commit it,",
};

function inspectionPhaseFailure(
  error: unknown,
  phase: ActiveScanPhase,
  mode: ScanMode,
): ScanFailureInput | undefined {
  const sizeFailure = metadataSizeFailure(error);
  if (sizeFailure !== undefined) {
    return { ...sourcePhaseFailure(phase, mode), ...sizeFailure };
  }
  if (
    !(error instanceof RepositoryInspectionError) ||
    error.path === undefined ||
    error.reason === undefined
  )
    return undefined;
  try {
    const path = normalizeRepositoryRelativePath(error.path);
    const failure = sourcePhaseFailure(phase, mode);
    return {
      ...failure,
      path,
      message: `${failure.message} ${INSPECTION_FAILURE_DETAILS[error.reason]}`,
      remediation: error.reason.startsWith("invalid-")
        ? `Correct this file${RECORD_FIX[mode]} then retry.`
        : "Provide a regular file or a link to a tracked target inside the repository at this path, or remove the link from the selected change, then retry.",
    };
  } catch {
    return sourcePhaseFailure(phase, mode);
  }
}

function gitCommandFailure(
  error: GitCommandError,
): ScanFailureInput | undefined {
  if (error.code === "GIT_OUTPUT_LIMIT_EXCEEDED") {
    return {
      code: error.code,
      message:
        "Zedbee stopped a Git command after it exceeded the configured output limit.",
      remediation: "Increase git.maxOutputBytes and try again.",
    };
  }
  if (error.code === "GIT_HARD_TIMEOUT") {
    return {
      code: error.code,
      message:
        "Zedbee stopped a Git command after it exceeded the configured hard timeout.",
      remediation:
        "Increase git.timeout or run zedbee scan with --timeout off.",
    };
  }
  return undefined;
}

function configPhaseFailure(
  error: ConfigError,
  mode: ScanMode,
): ScanFailureInput {
  switch (error.code) {
    case "CONFIG_UNSUPPORTED":
      return {
        code: error.code,
        message: "Zedbee found an unsupported configuration file.",
        remediation: "Replace it with .zedbeerc.jsonc and try again.",
      };
    case "CONFIG_OUTDATED":
      return {
        code: error.code,
        message:
          "This project's Zedbee settings were written for an earlier release.",
        remediation: `Run zedbee init to upgrade them, then ${mode === "base" ? "commit" : "stage"} the changes and scan again. Your choices are kept.`,
      };
    default:
      return {
        code: error.code,
        message: error.message,
        remediation: `Correct ${basename(error.configPath)}${RECORD_FIX[mode]} and try again.`,
      };
  }
}

function snapshotPhaseFailure(
  error: SnapshotError,
  mode: ScanMode,
): ScanFailureInput {
  if (error instanceof SnapshotNameClashError) {
    return {
      ...sourcePhaseFailure("snapshot-construction", mode),
      path: error.path,
      message: `Git tracks both ${error.otherPath} and ${error.path}. Their names differ only by letter case, and this computer's disk cannot hold both.`,
      remediation:
        "Rename or remove one of them in Git, then scan again. The commit that fixes this needs git commit --no-verify, because the commit before it still has both.",
    };
  }
  if (error instanceof SnapshotFileNameError) {
    return {
      code: error.code,
      path: error.path,
      message: `The name of a file in Git is not valid UTF-8: ${error.path}.`,
      remediation:
        "Rename or remove that file in Git, then scan again. The commit that fixes this needs git commit --no-verify, because the commit before it still has the old name.",
    };
  }
  if (error.code === "UNRESOLVED_INDEX" && mode !== "base") {
    return {
      code: error.code,
      message: "Zedbee cannot scan an index with unresolved entries.",
      remediation: "Resolve the staged merge entries and try again.",
    };
  }
  if (error.code === "INVALID_INDEX_PATH") {
    return mode !== "base"
      ? {
          code: error.code,
          message: "Zedbee refused an invalid staged repository path.",
          remediation:
            "Repair or remove the invalid Git index entry and try again.",
        }
      : {
          code: error.code,
          message: "Zedbee refused an invalid committed repository path.",
          remediation:
            "Choose a committed target without the invalid repository path, then retry.",
        };
  }
  if (error.code === "INVALID_TEMP_PATH") {
    return {
      code: error.code,
      message: "Zedbee refused an unsafe temporary snapshot path.",
      remediation: "Verify the system temporary directory and try again.",
    };
  }
  return sourcePhaseFailure("snapshot-construction", mode);
}

/** Failures whose message is the same whenever they happen. */
function typedFailure(error: unknown): ScanFailureInput | undefined {
  if (error instanceof ServiceUnavailableError) return SERVICE_FAILURE;
  if (error instanceof WorkingTreeCaptureError)
    return WORKING_TREE_CAPTURE_FAILURE;
  if (error instanceof BaseComparisonError)
    return BASE_COMPARISON_FAILURES[error.code];
  if (error instanceof GitResourcePolicyError) {
    return {
      code: "GIT_LIMITS_INVALID",
      message: `Zedbee cannot use the limits set for Git commands: ${error.message}`,
      remediation:
        "Correct --timeout or the git settings in .zedbeerc.jsonc, then retry.",
    };
  }
  return error instanceof GitCommandError
    ? gitCommandFailure(error)
    : undefined;
}

export function phaseFailure(
  error: unknown,
  phase: ActiveScanPhase,
  mode: ScanMode,
): ScanFailureInput {
  if (phase === "baseline-inspection" || phase === "target-inspection") {
    const failure = inspectionPhaseFailure(error, phase, mode);
    if (failure !== undefined) return failure;
  }
  const typed = typedFailure(error);
  if (typed !== undefined) return typed;
  if (phase === "configuration" && error instanceof ConfigError) {
    return configPhaseFailure(error, mode);
  }
  if (
    error instanceof SnapshotError &&
    (phase === "snapshot-construction" || error.code === "UNRESOLVED_INDEX")
  ) {
    return snapshotPhaseFailure(error, mode);
  }
  return sourcePhaseFailure(phase, mode);
}
