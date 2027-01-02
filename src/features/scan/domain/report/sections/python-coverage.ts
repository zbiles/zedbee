import { missingRuntimeNotice } from "#src/features/python/index.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { installedCliPath, shellQuotePath } from "../fix-command.js";

export function pythonCoverageNotices(report: ScanReport): readonly string[] {
  const notice = report.pythonCoverageNotice;
  if (notice === undefined) return [];
  const path = installedCliPath(report.installedCliCommand);
  return [
    missingRuntimeNotice(
      notice.fileCount,
      path === undefined
        ? undefined
        : `node ${shellQuotePath(path)} python install`,
    ),
  ];
}
