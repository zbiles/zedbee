import type { ScanReport } from "../../../../reports/index.js";
import { countNoun } from "../../../../../shared/count-label.js";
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
    `Python checks skipped for ${notice.fileCount} changed Python ${countNoun(notice.fileCount, "file")} (runtime not installed). From the repo root: ${command}`,
  ];
}
