import type { Observation } from "../../../core/findings/types.js";
import { mostlySame } from "../../../shared/line-similarity.js";
import { functionLines } from "./function-lines.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";

/**
 * Gives a function's old measurement its new name when only the name went
 * away, so renaming an old complex function does not report it as new. A copy
 * is no rename, since the original is still there.
 */
export function pairRenamedFunctions(
  baseline: ComplexitySnapshot,
  paired: readonly Observation[],
  target: ComplexitySnapshot,
  isOverLimit: (observation: Observation) => boolean,
): readonly Observation[] {
  const before = new Set(paired.map(({ identity }) => identity));
  const appeared = target.observations.filter(
    (observation) =>
      isOverLimit(observation) && !before.has(observation.identity),
  );
  if (appeared.length === 0) return paired;
  const after = new Set(target.observations.map(({ identity }) => identity));
  const gone = paired.filter(({ identity }) => !after.has(identity));
  const linesBefore = functionLines(baseline);
  const linesAfter = functionLines(target);
  const matches = appeared.map((next) => ({
    next,
    old: gone.filter(
      (old) =>
        old.entity?.file === next.entity?.file &&
        old.entity?.kind === next.entity?.kind &&
        mostlySame(linesBefore(old), linesAfter(next)),
    ),
  }));
  const renamed = new Map<Observation, Observation>();
  for (const { next, old } of matches) {
    const [only] = old;
    const claims = matches.filter((match) => match.old.includes(only!)).length;
    if (only !== undefined && old.length === 1 && claims === 1)
      renamed.set(only, next);
  }
  return paired.map((observation) => {
    const next = renamed.get(observation);
    if (next?.entity === undefined) return observation;
    const { identity, entity } = next;
    return { ...observation, identity, entity };
  });
}
