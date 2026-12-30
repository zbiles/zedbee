import { REPORT_PATH_PREFIX } from "../../headings.js";
import {
  chunkTerminalCells,
  terminalCellWidth,
} from "../../../../../shared/ui/text/cells.js";
import { opaqueTemporaryReportPath } from "../../../data/report-path.js";

export function opaquePathLines(
  label: "Path" | "Full report",
  path: string,
  width: number,
): string[] {
  const prefix = label === "Path" ? "       Path: " : REPORT_PATH_PREFIX;
  const prefixWidth = terminalCellWidth(prefix);
  const chunks = chunkTerminalCells(
    opaqueTemporaryReportPath(path),
    Math.max(1, width - prefixWidth),
  );
  return chunks.map((chunk, index) =>
    index === 0 ? `${prefix}${chunk}` : chunk,
  );
}
