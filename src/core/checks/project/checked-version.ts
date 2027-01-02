import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import type { StructuralParseFailure } from "#src/core/findings/types.js";
import type { CheckRunContext } from "../contract/adapter.js";

/** What a message calls the version of the code on this side. */
export function checkedVersion(
  { snapshots }: CheckRunContext,
  side: SnapshotSide,
): StructuralParseFailure["snapshot"] {
  return side === "target" && snapshots.targetRef === "index" ? "staged" : side;
}
