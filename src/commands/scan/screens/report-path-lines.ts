import { opaqueTemporaryReportPath } from "../../../features/reports/index.js";
import { chunkTerminalCells } from "../../../shared/ui/text/cells.js";

/** A labeled report path, split so each line fits without word wrapping. */
export function reportPathLines(
  label: "Path" | "Full report",
  path: string,
  width: number,
): readonly string[] {
  const prefix = `${label}: `;
  return chunkTerminalCells(
    opaqueTemporaryReportPath(path),
    Math.max(1, width - prefix.length),
  ).map((chunk, index) => (index === 0 ? `${prefix}${chunk}` : chunk));
}
