import type { SnapshotSide } from "../../core/configuration/file-policy.js";
import type { RepositoryInspection } from "../../core/project/types.js";
import type { CheckRunContext } from "../contract/adapter.js";

interface ContextSnapshot {
  readonly directory: string;
  readonly inspection: RepositoryInspection;
  /** The resolved Git identity, when the side is a commit. */
  readonly ref: string | null | undefined;
}

/** One side of a comparison, so callers need not pair its fields up again. */
export function contextSnapshot(
  context: Pick<
    CheckRunContext,
    "snapshots" | "baselineInspection" | "targetInspection"
  >,
  side: SnapshotSide,
): ContextSnapshot {
  const { snapshots } = context;
  return side === "baseline"
    ? {
        directory: snapshots.baselineDir,
        inspection: context.baselineInspection,
        ref: snapshots.baselineRef,
      }
    : {
        directory: snapshots.targetDir,
        inspection: context.targetInspection,
        ref: snapshots.targetRef,
      };
}
