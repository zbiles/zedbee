import { repairFindingForMode } from "../comparison-repair.js";
import { omittedFindingLines, isUnresolvedModule } from "./finding-priority.js";
import type {
  Finding,
  ManagedAutomaticFix,
} from "../../../../../core/findings/types.js";
import {
  presentIncompleteChecks,
  type IncompleteCheckPresentation,
} from "./incomplete-checks.js";
import { compareCodeUnits } from "../../../../../shared/compare.js";
import type { ScanReport } from "../../../../reports/index.js";
import type { TerminalPresentation } from "../presentation.js";
import type { ReportMaintenanceWarning } from "../../../../reports/index.js";

export interface ScanResultSections {
  readonly blockingFindings: readonly Finding[];
  readonly warningFindings: readonly Finding[];
  readonly disclosures: ScanReport["networkDisclosures"];
  readonly incompleteChecks: readonly IncompleteCheckPresentation[];
  readonly reportWarnings: readonly ReportMaintenanceWarning[];
  readonly previewNotes: readonly string[];
  readonly automaticFixes: readonly ManagedAutomaticFix[];
}

function automaticFixes(
  report: ScanReport,
  presentation: TerminalPresentation,
): readonly ManagedAutomaticFix[] {
  if (report.mode !== "index") return [];
  const unique = new Map<string, ManagedAutomaticFix>();
  for (const finding of [
    ...presentation.findings,
    ...report.summary.findings,
  ]) {
    const automaticFix = finding.automaticFix;
    if (automaticFix === undefined) continue;
    unique.set(automaticFix.command.join("\u0000"), automaticFix);
  }
  return Object.freeze(
    [...unique.entries()]
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([, automaticFix]) => automaticFix),
  );
}

export function buildScanResultSections(
  report: ScanReport,
  presentation: TerminalPresentation,
): ScanResultSections {
  const findings = presentation.findings.map((finding) =>
    repairFindingForMode(finding, report.mode),
  );
  return Object.freeze({
    blockingFindings: Object.freeze(
      findings.filter(({ severity }) => severity === "error"),
    ),
    warningFindings: Object.freeze(
      findings.filter(({ severity }) => severity !== "error"),
    ),
    disclosures: Object.freeze([...report.networkDisclosures]),
    incompleteChecks: Object.freeze(
      presentIncompleteChecks(report.checks, report),
    ),
    reportWarnings: Object.freeze([...presentation.warnings]),
    previewNotes: Object.freeze([
      ...(presentation.abbreviated
        ? omittedFindingLines(report.summary.findings, presentation.findings)
        : []),
      ...(report.mode === "index" &&
      report.summary.findings.some(isUnresolvedModule)
        ? [
            "Review the staged diff for unresolved imports; include every affected importer.",
          ]
        : []),
    ]),
    automaticFixes: automaticFixes(report, presentation),
  });
}
