import type { Observation } from "../../../core/findings/types.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";

/** Lines such as `}` are in every function, so they say nothing about it. */
const MEANINGFUL = /[\p{L}\p{N}]/u;

/** How often each meaningful line of a function appears in it. */
export interface FunctionLines {
  readonly counts: ReadonlyMap<string, number>;
  readonly total: number;
}

export type LinesOf = (observation: Observation) => FunctionLines;

/** Reads the lines of measured functions, splitting each file only once. */
export function functionLines({ files }: ComplexitySnapshot): LinesOf {
  const split = new Map<string, readonly string[]>();
  return ({ location, entity }) => {
    const file = entity?.file ?? "";
    let lines = split.get(file);
    if (lines === undefined) {
      lines = (files[file] ?? "").split(/\r?\n/u).map((line) => line.trim());
      split.set(file, lines);
    }
    const { startLine = 1, endLine = startLine } = location ?? {};
    const own = lines
      .slice(startLine - 1, endLine)
      .filter((line) => MEANINGFUL.test(line));
    const counts = new Map<string, number>();
    for (const line of own) counts.set(line, (counts.get(line) ?? 0) + 1);
    return { counts, total: own.length };
  };
}

/** The share of the longer function that both have, from 0 to 1. */
export function similarity(
  before: FunctionLines,
  after: FunctionLines,
): number {
  const longer = Math.max(before.total, after.total);
  const shorter = Math.min(before.total, after.total);
  // Too different in length to be mostly the same, so skip the comparison.
  if (shorter * 2 <= longer) return 0;
  let shared = 0;
  for (const [line, count] of before.counts)
    shared += Math.min(count, after.counts.get(line) ?? 0);
  return shared / longer;
}

/** True when most of both functions is the same lines. */
export function mostlySame(before: FunctionLines, after: FunctionLines) {
  return similarity(before, after) > 0.5;
}
