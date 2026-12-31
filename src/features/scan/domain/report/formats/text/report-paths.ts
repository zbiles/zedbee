import { REPORT_PATH_PREFIX } from "../../../../../reports/index.js";
import {
  chunkTerminalCells,
  terminalCellWidth,
} from "../../../../../../shared/text/cells.js";
import { opaqueTemporaryReportPath } from "../../../../../reports/index.js";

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
