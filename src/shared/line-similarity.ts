/** Lines such as `}` are in every function, so they say nothing about it. */
const MEANINGFUL = /[\p{L}\p{N}]/u;

/** How often each meaningful line of some code appears in it. */
export interface LineCounts {
  readonly counts: ReadonlyMap<string, number>;
  readonly total: number;
}

/** Counts the meaningful lines, whatever their indentation. */
export function countLines(lines: readonly string[]): LineCounts {
  const own = lines
    .map((line) => line.trim())
    .filter((line) => MEANINGFUL.test(line));
  const counts = new Map<string, number>();
  for (const line of own) counts.set(line, (counts.get(line) ?? 0) + 1);
  return { counts, total: own.length };
}

/** The share of the longer code that both have, from 0 to 1. */
export function similarity(before: LineCounts, after: LineCounts): number {
  const longer = Math.max(before.total, after.total);
  const shorter = Math.min(before.total, after.total);
  // Too different in length to be mostly the same, so skip the comparison.
  if (shorter * 2 <= longer) return 0;
  let shared = 0;
  for (const [line, count] of before.counts)
    shared += Math.min(count, after.counts.get(line) ?? 0);
  return shared / longer;
}

/** True when most of both is the same lines. */
export function mostlySame(before: LineCounts, after: LineCounts): boolean {
  return similarity(before, after) > 0.5;
}
