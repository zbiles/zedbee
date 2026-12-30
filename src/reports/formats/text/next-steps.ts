import type { Finding, ManagedAutomaticFix } from "../../../findings/types.js";
import type { ScanReport } from "../../../scan/report.js";
import { wrapPrefixedTerminalWords as wrapWords } from "../../../terminal/text/cells.js";
import type { TerminalPresentation } from "../../presentation.js";
import { validateTemporaryReportPath } from "../../report-path.js";
import type { ReportCalloutLine } from "../../sections/callouts.js";
import {
  managedFixGuidanceLines,
  nextStepsLines,
} from "../../sections/next-steps.js";
import type { ScanResultSections } from "../../sections/result-sections.js";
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
    (line) => line.kind === "text" && line.value === "COMPLETE REPORT",
  );
  return [
    ...callouts.flatMap((line) => [
      ...(line.kind === "text" && line.value === "COMPLETE REPORT"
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
        "NEXT STEP",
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
      ...(report.installedCliCommand === undefined
        ? {}
        : { installedCliCommand: report.installedCliCommand }),
    }).flatMap((line) =>
      line === ""
        ? [""]
        : line.startsWith("Full report: ")
          ? opaquePathLines("Full report", presentation.reportPath!, width)
          : wrapWords(line, width),
    ),
  ];
}
