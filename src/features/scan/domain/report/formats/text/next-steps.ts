import { HEADINGS } from "#src/features/reports/index.js";
import { REPORT_PATH_PREFIX } from "#src/features/reports/index.js";
import { defined } from "#src/shared/defined.js";
import type { Finding, ManagedAutomaticFix } from "#src/core/findings/types.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { wrapPrefixedTerminalWords as wrapWords } from "#src/shared/text/cells.js";
import type { TerminalPresentation } from "#src/features/scan/domain/report/presentation.js";
import { validateTemporaryReportPath } from "#src/features/reports/index.js";
import type { ReportCalloutLine } from "#src/features/scan/domain/report/sections/callouts.js";
import {
  managedFixGuidanceLines,
  nextStepsLines,
} from "#src/features/scan/domain/report/sections/next-steps.js";
import type { ScanResultSections } from "#src/features/scan/domain/report/sections/result-sections.js";
import { opaquePathLines } from "./report-paths.js";

export function calloutLines(
  callouts: readonly ReportCalloutLine[],
  width: number,
  automaticFixes: readonly ManagedAutomaticFix[] = [],
  installedCliCommand?: readonly string[],
): string[] {
  const managedFixes = managedFixGuidanceLines(
    automaticFixes,
    installedCliCommand,
  );
  const hasCompleteReport = callouts.some(
    (line) => line.kind === "text" && line.value === HEADINGS.completeReport,
  );
  return [
    ...callouts.flatMap((line) => [
      ...(line.kind === "text" && line.value === HEADINGS.completeReport
        ? managedFixes.flatMap((value) => wrapWords(value, width))
        : []),
      ...(line.kind === "text"
        ? wrapWords(line.value, width)
        : [validateTemporaryReportPath(line.path)]),
    ]),
    ...(hasCompleteReport
      ? []
      : managedFixes.flatMap((value) => wrapWords(value, width))),
  ];
}

export function completeManagedFixLines(
  findings: readonly Finding[],
  width: number,
  installedCliCommand?: readonly string[],
): string[] {
  const managedFixes = managedFixGuidanceLines(
    findings.flatMap((finding) =>
      finding.automaticFix === undefined ? [] : [finding.automaticFix],
    ),
    installedCliCommand,
  );
  return managedFixes.length === 0
    ? []
    : [
        "",
        HEADINGS.nextStep,
        ...managedFixes.flatMap((line) => wrapWords(line, width)),
      ];
}

export function guidanceLines(
  report: ScanReport,
  presentation: TerminalPresentation | undefined,
  automaticFixes: ScanResultSections["automaticFixes"],
  width: number,
): string[] {
  if (
    presentation?.abbreviated !== true ||
    presentation.reportPath === undefined ||
    presentation.maximumAge === undefined
  ) {
    return [];
  }
  return [
    "",
    ...nextStepsLines({
      outcome: report.outcome,
      mode: report.mode,
      shown: presentation.findings.length,
      total: presentation.totalFindingCount,
      reportPath: presentation.reportPath,
      maximumAge: presentation.maximumAge,
      automaticFixes,
      ...defined({ installedCliCommand: report.installedCliCommand }),
    }).flatMap((line) =>
      line === ""
        ? [""]
        : line.startsWith(REPORT_PATH_PREFIX)
          ? opaquePathLines("Full report", presentation.reportPath!, width)
          : wrapWords(line, width),
    ),
  ];
}
