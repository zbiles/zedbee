import { defined } from "#src/shared/defined.js";
import { HEADINGS } from "#src/features/reports/index.js";
import { buildScanResultSections } from "../domain/report/sections/result-sections.js";
import {
  managedFixGuidanceLines,
  nextStepsLines,
} from "../domain/report/sections/next-steps.js";
import type { ScanReport } from "#src/features/reports/index.js";
import type { TerminalPresentation } from "../domain/report/presentation.js";

/** The heading, then the lines, of the steps this presentation calls for. */
export function stepLines({
  report,
  presentation,
}: {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
}): readonly string[] {
  const { automaticFixes } = buildScanResultSections(report, presentation);
  const { installedCliCommand } = report;
  if (!presentation.abbreviated) {
    const managedFixes = managedFixGuidanceLines(
      automaticFixes,
      installedCliCommand,
    );
    return managedFixes.length === 0
      ? []
      : [HEADINGS.nextStep, ...managedFixes];
  }
  if (
    presentation.reportPath === undefined ||
    presentation.maximumAge === undefined
  ) {
    return [];
  }
  return nextStepsLines({
    outcome: report.outcome,
    mode: report.mode,
    shown: presentation.findings.length,
    total: presentation.totalFindingCount,
    reportPath: presentation.reportPath,
    maximumAge: presentation.maximumAge,
    automaticFixes,
    ...defined({ installedCliCommand }),
  });
}
