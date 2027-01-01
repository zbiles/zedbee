import type { Observation } from "../../../core/findings/types.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";

/** Lines such as `}` are in every function, so they say nothing about it. */
const MEANINGFUL = /[\p{L}\p{N}]/u;

function countedLines(
  { location }: Observation,
  source: string,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const { startLine = 1, endLine = startLine } = location ?? {};
  for (const line of source.split(/\r?\n/u).slice(startLine - 1, endLine)) {
    const text = line.trim();
    if (MEANINGFUL.test(text)) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
}

function total(counts: ReadonlyMap<string, number>): number {
  return [...counts.values()].reduce((sum, count) => sum + count, 0);
}

/** True when most of both functions is the same lines. */
function mostlySame(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): boolean {
  let shared = 0;
  for (const [line, count] of before)
    shared += Math.min(count, after.get(line) ?? 0);
  return shared * 2 > Math.max(total(before), total(after));
}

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
  const lines = ({ files }: ComplexitySnapshot, observation: Observation) =>
    countedLines(observation, files[observation.entity?.file ?? ""] ?? "");
  const matches = appeared.map((next) => ({
    next,
    old: gone.filter(
      (old) =>
        old.entity?.file === next.entity?.file &&
        old.entity?.kind === next.entity?.kind &&
        mostlySame(lines(baseline, old), lines(target, next)),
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
