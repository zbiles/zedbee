import { gatesCommit } from "../../../../core/catalog/scan-mode.js";
import type { Finding } from "../../../../core/findings/types.js";
import type { ScanReport } from "../../../reports/index.js";
import type { ScanMode } from "../../../../core/catalog/scan-mode.js";

/** Managed fix commands read the index, so only a staged scan can offer them. */
export function repairFindingForMode(
  finding: Finding,
  mode?: ScanMode,
): Finding {
  if (
    mode === undefined ||
    gatesCommit(mode) ||
    finding.automaticFix === undefined
  )
    return finding;
  const { automaticFix, ...result } = finding;
  return {
    ...result,
    remediation:
      mode === "worktree"
        ? `Correct the file, or stage it and run ${automaticFix.command.join(" ")}, then scan again.`
        : "Correct the committed change, commit the fix, and rerun Zedbee over the same base range.",
  };
}

export function reportForComparisonRepairs(report: ScanReport): ScanReport {
  if (gatesCommit(report.mode)) return report;
  return {
    ...report,
    summary: {
      ...report.summary,
      findings: report.summary.findings.map((finding) =>
        repairFindingForMode(finding, report.mode),
      ),
    },
    checks: report.checks.map((check) => ({
      ...check,
      findings: check.findings.map((finding) =>
        repairFindingForMode(finding, report.mode),
      ),
    })),
  };
}
