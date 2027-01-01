import { diffLines } from "diff";
import { LIMITS } from "../../../shared/settings/limits.js";

/** How far an unchanged span of baseline lines moved, or undefined if edited. */
export type LineDelta = (
  startLine: number,
  endLine: number,
) => number | undefined;

/** Undefined when the two texts differ too much to compare in time. */
export function unchangedLineMapInTime(
  before: string,
  after: string,
): LineDelta | undefined {
  const components = diffLines(before, after, {
    timeout: LIMITS.results.lineDiffMs,
  });
  if (components === undefined) return undefined;
  const unchanged: { before: number; after: number; count: number }[] = [];
  let baselineLine = 1;
  let targetLine = 1;
  for (const component of components) {
    const count = component.count ?? 0;
    if (!component.added && !component.removed)
      unchanged.push({ before: baselineLine, after: targetLine, count });
    if (!component.added) baselineLine += count;
    if (!component.removed) targetLine += count;
  }
  return (startLine, endLine) => {
    let start = 0;
    let end = unchanged.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (unchanged[middle]!.before <= startLine) start = middle + 1;
      else end = middle;
    }
    const range = unchanged[start - 1];
    return range !== undefined && endLine < range.before + range.count
      ? range.after - range.before
      : undefined;
  };
}

export function unchangedLineMap(before: string, after: string): LineDelta {
  const map = unchangedLineMapInTime(before, after);
  if (map === undefined) throw new Error("Complexity comparison timed out.");
  return map;
}
