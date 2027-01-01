import { lineRuns } from "../../../shared/line-runs.js";

/** How far an unchanged span of baseline lines moved, or undefined if edited. */
export type LineDelta = (
  startLine: number,
  endLine: number,
) => number | undefined;

export function unchangedLineMap(before: string, after: string): LineDelta {
  const unchanged = lineRuns(before, after).filter((run) => run.unchanged);
  return (startLine, endLine) => {
    let start = 0;
    let end = unchanged.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (unchanged[middle]!.baselineStart <= startLine) start = middle + 1;
      else end = middle;
    }
    const run = unchanged[start - 1];
    return run !== undefined && endLine < run.baselineStart + run.baselineCount
      ? run.targetStart - run.baselineStart
      : undefined;
  };
}
