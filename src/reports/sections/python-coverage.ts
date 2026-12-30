import type { ScanReport } from "../../scan/report.js";
import { installedCliPath, shellQuotePath } from "../fix-command.js";

export function pythonCoverageNotices(report: ScanReport): readonly string[] {
  const notice = report.pythonCoverageNotice;
  if (notice === undefined) return [];
  const path = installedCliPath(report.installedCliCommand);
  const command =
    path === undefined
      ? "npx --no-install zedbee python install"
      : `node ${shellQuotePath(path)} python install`;
  return [
    `Python checks skipped for ${notice.fileCount} changed Python ${notice.fileCount === 1 ? "file" : "files"} (runtime not installed). From the repo root: ${command}`,
  ];
}
