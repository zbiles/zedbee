import { pythonCoverageNotices } from "../reporting/python-coverage.js";
import { noCompletedChecksText } from "../reporting/check-coverage.js";
import { partialStagingLines } from "../reporting/partial-staging.js";
import {
  reportForComparisonRepairs,
  repairFindingForMode,
} from "../reporting/comparison-repair.js";
import {
  blockedFindingLines,
  broadScopeSummaries,
  rangeCoverageSummaries,
  coverageLine,
  scanOutcomeDetail,
  scanOutcomeHeading,
  scanResultCountLine,
  skippedCheckSummaries,
} from "../reporting/check-coverage.js";
import { projectEslintNotices } from "../reporting/project-eslint-notices.js";
import { networkDisclosureSentence } from "../reporting/network-disclosure.js";
import {
  hookUpdateNotice,
  HOOK_UPDATE_TITLE,
} from "../reporting/hook-update-notice.js";
import { selectedChangesLine } from "../reporting/source-identity.js";
import type {
  CheckResult,
  Finding,
  ManagedAutomaticFix,
} from "../core/types.js";
import { CHECK_IDS } from "../config/schema.js";
import type { ScanReport } from "../scan/report.js";
import { validateReportDisplayStrings } from "../checks/sanitize-result.js";
import { compareCodeUnits } from "../core/compare.js";
import { findingCheckLabel } from "../reporting/check-label.js";
import {
  emptyChangesCopy,
  emptyStagedGuidance,
  scanSourceIdentityLine,
} from "../reporting/source-identity.js";
import {
  managedFixGuidanceLines,
  nextStepsLines,
} from "../reporting/next-steps.js";
import {
  opaqueTemporaryReportPath,
  validateTemporaryReportPath,
} from "../reporting/report-path.js";
import {
  buildReportCallouts,
  type ReportCalloutLine,
} from "../reporting/report-callouts.js";
import {
  buildScanResultSections,
  type ScanResultSections,
} from "../reporting/result-sections.js";
import type { TerminalPresentation } from "../reporting/presentation.js";
import type { ReportMaintenanceWarning } from "../reporting/temporary-reports.js";
import { presentIncompleteChecks } from "../reporting/incomplete-checks.js";
import { incompleteSectionLines } from "./incomplete.js";
import { terminalText, type TerminalTextTone } from "./terminal-style.js";
import {
  chunkTerminalCells,
  padStartTerminalCells,
  terminalCellWidth,
  truncateTerminalCells,
  wrapLabeledTerminalWords,
  wrapPrefixedTerminalWords as wrapWords,
} from "./terminal-cells.js";

export interface TextRendererOptions {
  width: number;
  color: boolean;
  verbose?: boolean;
  presentation?: TerminalPresentation;
}

const PRIMARY_TEXT_HEADINGS = new Set([
  "THAT STINGS",
  "SCAN INCOMPLETE",
  "SCAN PASSED",
  "SCAN BLOCKED",
  "BEE-UTIFUL",
  "COMMIT BLOCKED",
  "COMMIT ALLOWED",
  "BLOCKING FINDINGS",
  "WARNINGS",
  "NETWORK DISCLOSURE",
  "DISCLOSURES",
  "REPORT WARNINGS",
  "REPORT MAINTENANCE WARNING",
  "REPORT DELIVERY WARNING",
  "INCOMPLETE CHECKS",
  "SKIPPED CHECKS",
  "SCAN RESULT",
  HOOK_UPDATE_TITLE,
  "NEXT STEP",
  "COMPLETE REPORT",
]);

const FINDING_TEXT_LABELS: readonly string[] = [
  ...new Set(
    [...CHECK_IDS, "zedbee"].map((checkId) => findingCheckLabel(checkId)),
  ),
];

const FIX_LABEL_PATTERN = /^(\s*Fix:)(.*)$/u;
const FIX_CONTINUATION_PREFIX = " ".repeat("       Fix: ".length);
const MANAGED_FIX_COMMAND = "zedbee fix";

function textLineTone(line: string): TerminalTextTone {
  const trimmed = line.trimStart();
  if (PRIMARY_TEXT_HEADINGS.has(line)) return "primary";
  if (/^(?:Fix|Reason|Remediation): /u.test(trimmed)) return "reason";
  if (
    !line.startsWith(" ") &&
    FINDING_TEXT_LABELS.some(
      (label) => line === label || line.startsWith(`${label}  `),
    )
  ) {
    return "primary";
  }
  return "secondary";
}

function styleTextLines(lines: readonly string[], color: boolean): string[] {
  if (!color) return [...lines];
  let insideFix = false;
  return lines.map((line) => {
    const fix = FIX_LABEL_PATTERN.exec(line);
    if (fix !== null) {
      insideFix = true;
      return `${terminalText(fix[1]!, "reason", true)}${styleFixExplanation(fix[2]!)}`;
    }
    if (
      insideFix &&
      line.startsWith(FIX_CONTINUATION_PREFIX) &&
      line.trim().length > 0
    ) {
      return styleFixExplanation(line);
    }
    insideFix = false;
    return line.length === 0
      ? line
      : terminalText(line, textLineTone(line), true);
  });
}

function styleFixExplanation(value: string): string {
  return value
    .split(MANAGED_FIX_COMMAND)
    .flatMap((part, index, parts) => [
      terminalText(part, "primary", true),
      ...(index === parts.length - 1
        ? []
        : [terminalText(MANAGED_FIX_COMMAND, "reason", true)]),
    ])
    .join("");
}

function descriptionLines(
  label: "Issue" | "Fix" | "Attribution" | "Path",
  value: string,
  width: number,
): string[] {
  const indent = label === "Attribution" ? "    " : "       ";
  return wrapLabeledTerminalWords(`${indent}${label}: `, value, width);
}

function opaquePathLines(
  label: "Path" | "Full report",
  path: string,
  width: number,
): string[] {
  const prefix = label === "Path" ? "       Path: " : "Full report: ";
  const prefixWidth = terminalCellWidth(prefix);
  const chunks = chunkTerminalCells(
    opaqueTemporaryReportPath(path),
    Math.max(1, width - prefixWidth),
  );
  return chunks.map((chunk, index) =>
    index === 0 ? `${prefix}${chunk}` : chunk,
  );
}

function automaticCountLine(report: ScanReport): string {
  const { passed, warnings, failed } = report.summary;
  const checkLabel = passed === 1 ? "check" : "checks";
  const blockingLabel = failed === 1 ? "finding" : "findings";
  const warningLabel = warnings === 1 ? "finding" : "findings";
  const passedText =
    report.summary.passed === 0 &&
    report.checks.every((check) => check.status !== "completed")
      ? noCompletedChecksText(report)
      : `${passed} ${checkLabel} passed`;
  return `${passedText} · ${failed} blocking ${blockingLabel} · ${warnings} warning ${warningLabel}`;
}

function resultIdentityLines(report: ScanReport): string[] {
  return [scanSourceIdentityLine(report), selectedChangesLine(report)].filter(
    (line): line is string => line !== undefined,
  );
}

function headline(
  report: ScanReport,
  visible: readonly Finding[],
  width: number,
): string[] {
  const title =
    report.mode === "base"
      ? scanOutcomeHeading(report)
      : report.outcome === "pass"
        ? "BEE-UTIFUL"
        : report.outcome === "blocked"
          ? "THAT STINGS"
          : "SCAN INCOMPLETE";
  return [
    title,
    ...resultDetailLines(report, visible, width),
    ...[
      ...resultIdentityLines(report),
      scanResultCountLine(report, report.outcome !== "pass"),
      coverageLine(report),
      ...(report.mode === "base"
        ? rangeCoverageSummaries(report)
        : broadScopeSummaries(report.checks)),
    ].flatMap((line) => wrapWords(line, width)),
  ];
}

function findingHeader(finding: Finding, width: number): string[] {
  const left = `${findingCheckLabel(finding.check)}  ${finding.rule}`;
  const location = finding.location;
  if (location === undefined) return chunkTerminalCells(left, width);
  const right = `${location.file}:${location.startLine ?? 1}`;
  const gap = width - terminalCellWidth(left) - terminalCellWidth(right);
  if (gap >= 8) return [`${left}${" ".repeat(gap)}${right}`];
  return [
    ...chunkTerminalCells(left, width),
    ...chunkTerminalCells(right, width).map((line) =>
      padStartTerminalCells(line, width),
    ),
  ];
}

function sourceLine(finding: Finding, width: number): string | undefined {
  const excerpt = finding.sourceExcerpt;
  if (excerpt === undefined) return undefined;
  const text = excerpt.redacted ? "[redacted]" : (excerpt.text ?? "");
  return truncateTerminalCells(
    `${String(excerpt.line).padStart(4)} │ ${text}`,
    width,
  );
}

function findingLines(
  finding: Finding,
  width: number,
  verbose: boolean,
): string[] {
  const source = sourceLine(finding, width);
  const lines = [
    ...findingHeader(finding, width),
    ...(source === undefined ? [] : [source]),
    ...descriptionLines("Issue", finding.message, width),
  ];
  if (finding.remediation !== undefined) {
    lines.push(...descriptionLines("Fix", finding.remediation, width));
  }
  if (verbose) {
    const evidence = [...finding.attribution.evidence].sort(compareCodeUnits);
    lines.push(
      ...descriptionLines(
        "Attribution",
        `${finding.attribution.kind}${
          evidence.length === 0 ? "" : ` · ${evidence.join(" · ")}`
        }`,
        width,
      ),
    );
  }
  return lines;
}

function renderedFindings(
  findings: readonly Finding[],
  width: number,
  verbose: boolean,
): string[] {
  return findings.flatMap((finding) => [
    "",
    ...findingLines(finding, width, verbose),
  ]);
}

function findingSectionLines(
  heading: "BLOCKING FINDINGS" | "WARNINGS",
  findings: readonly Finding[],
  width: number,
  verbose: boolean,
): string[] {
  if (findings.length === 0) return [];
  return ["", heading, ...renderedFindings(findings, width, verbose)];
}

function disclosureSentenceLines(
  disclosures: ScanReport["networkDisclosures"],
  width: number,
): string[] {
  return disclosures.flatMap((disclosure) =>
    wrapWords(networkDisclosureSentence(disclosure), width, "  "),
  );
}

function disclosureSectionLines(
  heading: "NETWORK DISCLOSURE" | "DISCLOSURES",
  disclosures: ScanReport["networkDisclosures"],
  width: number,
): string[] {
  if (disclosures.length === 0) return [];
  return ["", heading, ...disclosureSentenceLines(disclosures, width)];
}

function warningBodyLines(
  warning: ReportMaintenanceWarning,
  width: number,
): string[] {
  return [
    ...wrapWords(warning.code.replaceAll("_", " "), width),
    ...descriptionLines("Issue", warning.message, width),
    ...(warning.path === undefined
      ? []
      : opaquePathLines("Path", warning.path, width)),
  ];
}

function maintenanceWarningLines(
  warnings: readonly ReportMaintenanceWarning[],
  width: number,
): string[] {
  if (warnings.length === 0) return [];
  return warnings.flatMap((warning) => [
    "",
    "REPORT MAINTENANCE WARNING",
    ...warningBodyLines(warning, width),
  ]);
}

function reportWarningsSectionLines(
  warnings: readonly ReportMaintenanceWarning[],
  width: number,
): string[] {
  if (warnings.length === 0) return [];
  return [
    "",
    "REPORT WARNINGS",
    ...warnings.flatMap((warning, index) => [
      ...(index === 0 ? [] : [""]),
      ...warningBodyLines(warning, width),
    ]),
  ];
}

function calloutLines(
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

function completeManagedFixLines(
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

function resultDetailLines(
  report: ScanReport,
  visible: readonly Finding[],
  width: number,
): readonly string[] {
  const blocker = blockedFindingLines(report, visible, width);
  return blocker.length > 0
    ? blocker
    : wrapWords(scanOutcomeDetail(report), width);
}

function automaticHeadline(
  report: ScanReport,
  presentation: TerminalPresentation,
  visible: readonly Finding[],
  width: number,
): string[] {
  const previewLine = presentation.abbreviated
    ? [
        `Showing ${presentation.findings.length} of ${presentation.totalFindingCount} findings.`,
      ]
    : [];
  const title = scanOutcomeHeading(report);
  return [
    title,
    ...(report.outcome === "incomplete"
      ? wrapWords(scanOutcomeDetail(report, true), width)
      : resultDetailLines(report, visible, width)),
    ...[
      ...resultIdentityLines(report),
      automaticCountLine(report),
      coverageLine(report),
      ...(report.mode === "base"
        ? rangeCoverageSummaries(report)
        : broadScopeSummaries(report.checks)),
      ...previewLine,
    ].flatMap((line) => wrapWords(line, width)),
  ];
}

function skippedReasonLines(
  checks: readonly CheckResult[],
  width: number,
): string[] {
  const summaries = skippedCheckSummaries(checks);
  return summaries.length === 0
    ? []
    : [
        "",
        "SKIPPED CHECKS",
        ...summaries.flatMap((line) => wrapWords(line, width)),
      ];
}

function hookUpdateLines(report: ScanReport, width: number): string[] {
  const notice = hookUpdateNotice(report);
  return notice === undefined
    ? []
    : [
        "",
        HOOK_UPDATE_TITLE,
        ...wrapWords(notice.message, width),
        ...wrapWords(notice.remediation, width),
        "",
      ];
}

function presentedFindings(
  presentation: TerminalPresentation,
  mode: ScanReport["mode"],
): readonly Finding[] {
  return validateReportDisplayStrings({
    checks: [],
    summary: {
      findings: presentation.findings.map((finding) =>
        repairFindingForMode(finding, mode),
      ),
    },
  }).summaryFindings;
}

function automaticTextLines(
  report: ScanReport,
  sanitized: ReturnType<typeof validateReportDisplayStrings>,
  presentation: TerminalPresentation,
  width: number,
  verbose: boolean,
): string[] {
  const selectedFindings = presentedFindings(presentation, report.mode);
  const sections = buildScanResultSections(
    { ...report, checks: sanitized.checks },
    { ...presentation, findings: selectedFindings },
  );
  const callouts = buildReportCallouts(
    presentation,
    report.presentationPolicy.agentGuidance,
    report,
  );
  return [
    ...calloutLines(callouts.opening, width),
    "",
    ...findingSectionLines(
      "BLOCKING FINDINGS",
      sections.blockingFindings,
      width,
      verbose,
    ),
    ...findingSectionLines(
      "WARNINGS",
      sections.warningFindings,
      width,
      verbose,
    ),
    ...sections.previewNotes.flatMap((line) => wrapWords(line, width)),
    ...projectEslintNotices(report).flatMap((line) => wrapWords(line, width)),
    ...pythonCoverageNotices(report).flatMap((line) => wrapWords(line, width)),
    ...skippedReasonLines(sanitized.checks, width),
    ...disclosureSectionLines("DISCLOSURES", sections.disclosures, width),
    ...reportWarningsSectionLines(sections.reportWarnings, width),
    ...incompleteSectionLines(sections.incompleteChecks, width),
    "",
    "SCAN RESULT",
    ...automaticHeadline(report, presentation, selectedFindings, width),
    ...emptyStagedGuidance(report).flatMap((line) => wrapWords(line, width)),
    ...hookUpdateLines(report, width),
    ...partialStagingLines(report).flatMap((line) => wrapWords(line, width)),
    "",
    ...calloutLines(
      callouts.closing,
      width,
      sections.automaticFixes,
      report.installedCliCommand,
    ),
  ];
}

function guidanceLines(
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

function deliveryFallbackLines(
  presentation: TerminalPresentation | undefined,
  width: number,
): string[] {
  if (presentation?.completeOutputFallback !== true) return [];
  const count = presentation.totalFindingCount;
  const findingLabel = count === 1 ? "finding is" : "findings are";
  return [
    "",
    "REPORT DELIVERY WARNING",
    ...wrapWords(
      "Zedbee could not safely retain the temporary report, so it was removed.",
      width,
    ),
    ...wrapWords(
      `Nothing was hidden; all ${count} ${findingLabel} shown above.`,
      width,
    ),
  ];
}

export function renderText(
  report: ScanReport,
  options: TextRendererOptions,
): string {
  report = reportForComparisonRepairs(report);
  const sanitized = validateReportDisplayStrings(report);
  const width = Math.max(20, options.width);
  if (options.presentation?.automatic === true) {
    return `${styleTextLines(
      automaticTextLines(
        report,
        sanitized,
        options.presentation,
        width,
        options.verbose === true,
      ),
      options.color,
    ).join("\n")}\n`;
  }
  const displayedFindings =
    options.presentation === undefined
      ? sanitized.summaryFindings
      : presentedFindings(options.presentation, report.mode);
  const sections =
    options.presentation === undefined
      ? undefined
      : buildScanResultSections(report, options.presentation);
  const lines = [
    ...headline(report, displayedFindings, width),
    ...emptyStagedGuidance(report).flatMap((line) => wrapWords(line, width)),
    ...hookUpdateLines(report, width),
    ...partialStagingLines(report).flatMap((line) => wrapWords(line, width)),
    ...projectEslintNotices(report).flatMap((line) => wrapWords(line, width)),
    ...pythonCoverageNotices(report).flatMap((line) => wrapWords(line, width)),
    ...skippedReasonLines(sanitized.checks, width),
    ...incompleteSectionLines(
      presentIncompleteChecks(sanitized.checks, report),
      width,
    ),
    ...renderedFindings(displayedFindings, width, options.verbose === true),
    ...disclosureSectionLines(
      "NETWORK DISCLOSURE",
      report.networkDisclosures,
      width,
    ),
    ...completeManagedFixLines(
      sanitized.summaryFindings,
      width,
      report.installedCliCommand,
    ),
    ...(sections?.previewNotes ?? []).flatMap((line) => wrapWords(line, width)),
    ...guidanceLines(
      report,
      options.presentation,
      sections?.automaticFixes ?? [],
      width,
    ),
    ...maintenanceWarningLines(options.presentation?.warnings ?? [], width),
    ...deliveryFallbackLines(options.presentation, width),
  ];
  return `${styleTextLines(lines, options.color).join("\n")}\n`;
}
