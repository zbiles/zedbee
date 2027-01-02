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

interface Code {
  readonly lines: () => LineCounts;
}

/** How many lines must be the same for code to count as its earlier self. */
type NeededMatch<After, Before> = (
  next: After,
  old: Before,
) => "most" | "all" | "never";

/** Counts the lines of each piece of code once, when they are first needed. */
function countOnce(): (code: Code) => LineCounts {
  const counted = new Map<Code, LineCounts>();
  return (code) => {
    const lines = counted.get(code) ?? code.lines();
    counted.set(code, lines);
    return lines;
  };
}

/** Pairs code with its earlier self, leaving out any that two could claim. */
export function pairByLines<After extends Code, Before extends Code>(
  nexts: readonly After[],
  olds: readonly Before[],
  needed: NeededMatch<After, Before>,
): Map<After, Before> {
  const linesOf = countOnce();
  /**
   * The one with the most lines in common, unless two are as close. Length
   * tells a function from one nested in it, which shares most of its lines.
   */
  const closest = (next: After): Before | undefined => {
    const [first, second] = olds
      .flatMap((old) => {
        const match = needed(next, old);
        if (match === "never") return [];
        const before = linesOf(old);
        const after = linesOf(next);
        const score = similarity(before, after);
        const lengthGap = Math.abs(before.total - after.total);
        return (match === "all" ? score === 1 : score > 0.5)
          ? [{ old, score, lengthGap }]
          : [];
      })
      .sort(
        (left, right) =>
          right.score - left.score || left.lengthGap - right.lengthGap,
      );
    return first?.score === second?.score &&
      first?.lengthGap === second?.lengthGap
      ? undefined
      : first?.old;
  };
  const claims = new Map<Before, After[]>();
  for (const next of nexts) {
    const old = closest(next);
    if (old !== undefined) claims.set(old, [...(claims.get(old) ?? []), next]);
  }
  const pairs = new Map<After, Before>();
  for (const [old, [only, other]] of claims)
    if (only !== undefined && other === undefined) pairs.set(only, old);
  return pairs;
}
