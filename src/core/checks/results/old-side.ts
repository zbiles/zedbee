import type { Observation } from "#src/core/findings/types.js";
import type { CheckRunContext } from "../contract/adapter.js";
import { needsOldSide } from "./needs-old-side.js";

export interface OldSide<Side> {
  /** Undefined when the old code could not be analyzed. */
  readonly side?: Side;
  /** Fails when the new problems need an old side that could not be analyzed. */
  compareWith(newSideProblems: readonly Observation[]): void;
}

/**
 * Analyzes the old code for a check that always reads it. A commit may be what
 * repairs old code that cannot be analyzed, so that only matters when there are
 * new problems to compare.
 */
export async function collectOldSide<Side>(
  context: CheckRunContext,
  collect: () => Promise<Side>,
): Promise<OldSide<Side>> {
  try {
    return { side: await collect(), compareWith: () => {} };
  } catch (error) {
    context.signal.throwIfAborted();
    return {
      compareWith(newSideProblems) {
        if (needsOldSide(context, newSideProblems)) throw error;
      },
    };
  }
}
