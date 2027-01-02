import type { Observation } from "#src/core/findings/types.js";
import type { CheckRunContext } from "../contract/adapter.js";

/**
 * Old problems only tell which of the new side's problems are new, so a clean
 * new side needs no comparison. A base comparison also reports the old files it
 * covered, so it always checks both sides.
 */
export function needsOldSide(
  { baseComparison }: CheckRunContext,
  newSideProblems: readonly Observation[],
): boolean {
  return newSideProblems.length > 0 || baseComparison === true;
}
