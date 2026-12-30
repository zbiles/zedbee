import type { ScanReport } from "../../../../reports/index.js";
import { countNoun } from "../../../../../shared/count-label.js";

/** Render bounded, escaped path names without exposing working-tree contents. */
export function partialStagingLines(report: ScanReport): readonly string[] {
  if (report.mode !== "index" || !report.partlyStagedPaths?.length) return [];
  const paths = report.partlyStagedPaths;
  const escaped = paths
    .slice(0, 10)
    .map((path) =>
      JSON.stringify(path).replace(
        /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
        (character) =>
          `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
      ),
    );
  const remaining = paths.length - escaped.length;
  return [
    "These working copies differ from the staged versions used by this scan:",
    ...escaped,
    ...(remaining > 0
      ? [`${remaining} more ${countNoun(remaining, "path")}.`]
      : []),
  ];
}
