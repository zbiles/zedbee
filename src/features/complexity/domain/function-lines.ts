import type { Observation } from "../../../core/findings/types.js";
import {
  countLines,
  type LineCounts,
} from "../../../shared/line-similarity.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";

/** Reads the lines of measured functions, splitting each file only once. */
export function functionLines({
  files,
}: ComplexitySnapshot): (observation: Observation) => LineCounts {
  const split = new Map<string, readonly string[]>();
  return ({ location, entity }) => {
    const file = entity?.file ?? "";
    let lines = split.get(file);
    if (lines === undefined) {
      lines = (files[file] ?? "").split(/\r?\n/u);
      split.set(file, lines);
    }
    const { startLine = 1, endLine = startLine } = location ?? {};
    return countLines(lines.slice(startLine - 1, endLine));
  };
}
