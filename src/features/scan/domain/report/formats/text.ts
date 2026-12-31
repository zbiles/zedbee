import { HEADINGS } from "../../../../reports/index.js";
import { validateReportDisplayStrings } from "../../../../../core/checks/results/sanitize-result.js";
import type { Finding } from "../../../../../core/findings/types.js";
import {
  reportForComparisonRepairs,
  repairFindingForMode,
} from "../comparison-repair.js";
import type { ScanReport } from "../../../../reports/index.js";
import { wrapPrefixedTerminalWords as wrapWords } from "../../../../../shared/text/cells.js";
import type { TerminalPresentation } from "../presentation.js";
import { buildReportCallouts } from "../sections/callouts.js";
import { presentIncompleteChecks } from "../sections/incomplete-checks.js";
import { partialStagingLines } from "../sections/partial-staging.js";
import { projectEslintNotices } from "../sections/project-eslint-notices.js";
import { pythonCoverageNotices } from "../sections/python-coverage.js";
import { buildScanResultSections } from "../sections/result-sections.js";
import { emptyStagedGuidance } from "../sections/source-identity.js";
import { incompleteSectionLines } from "./incomplete.js";
import { renderedFindings, findingSectionLines } from "./text/findings.js";
import { headline, automaticHeadline } from "./text/headline.js";
import {
  calloutLines,
  completeManagedFixLines,
  guidanceLines,
} from "./text/next-steps.js";
import {
  disclosureSectionLines,
  maintenanceWarningLines,
  reportWarningsSectionLines,
  skippedReasonLines,
  hookUpdateLines,
  deliveryFallbackLines,
} from "./text/notices.js";
import { styleTextLines } from "./text/style.js";

interface TextRendererOptions {
  width: number;
  color: boolean;
  verbose?: boolean;
  presentation?: TerminalPresentation;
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

interface TextInput {
  readonly report: ScanReport;
  readonly sanitized: ReturnType<typeof validateReportDisplayStrings>;
  readonly width: number;
  readonly verbose: boolean;
}

function wrapAll(lines: readonly string[], width: number): string[] {
  return lines.flatMap((line) => wrapWords(line, width));
}

function automaticTextLines(
  { report, sanitized, width, verbose }: TextInput,
  presentation: TerminalPresentation,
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
      HEADINGS.blockingFindings,
      sections.blockingFindings,
      width,
      verbose,
    ),
    ...findingSectionLines(
      HEADINGS.warnings,
      sections.warningFindings,
      width,
      verbose,
    ),
    ...wrapAll(sections.previewNotes, width),
    ...wrapAll(projectEslintNotices(report), width),
    ...wrapAll(pythonCoverageNotices(report), width),
    ...skippedReasonLines(sanitized.checks, width),
    ...disclosureSectionLines(
      HEADINGS.disclosures,
      sections.disclosures,
      width,
    ),
    ...reportWarningsSectionLines(sections.reportWarnings, width),
    ...incompleteSectionLines(sections.incompleteChecks, width),
    "",
    HEADINGS.scanResult,
    ...automaticHeadline(report, presentation, selectedFindings, width),
    ...wrapAll(emptyStagedGuidance(report), width),
    ...hookUpdateLines(report, width),
    ...wrapAll(partialStagingLines(report), width),
    "",
    ...calloutLines(
      callouts.closing,
      width,
      sections.automaticFixes,
      report.installedCliCommand,
    ),
  ];
}

/** Output for an explicitly requested format, which lists every section. */
function requestedTextLines(
  { report, sanitized, width, verbose }: TextInput,
  presentation: TerminalPresentation | undefined,
): string[] {
  const displayedFindings =
    presentation === undefined
      ? sanitized.summaryFindings
      : presentedFindings(presentation, report.mode);
  const sections =
    presentation === undefined
      ? undefined
      : buildScanResultSections(report, presentation);
  return [
    ...headline(report, displayedFindings, width),
    ...wrapAll(emptyStagedGuidance(report), width),
    ...hookUpdateLines(report, width),
    ...wrapAll(partialStagingLines(report), width),
    ...wrapAll(projectEslintNotices(report), width),
    ...wrapAll(pythonCoverageNotices(report), width),
    ...skippedReasonLines(sanitized.checks, width),
    ...incompleteSectionLines(
      presentIncompleteChecks(sanitized.checks, report),
      width,
    ),
    ...renderedFindings(displayedFindings, width, verbose),
    ...disclosureSectionLines(
      HEADINGS.networkDisclosure,
      report.networkDisclosures,
      width,
    ),
    ...completeManagedFixLines(
      sanitized.summaryFindings,
      width,
      report.installedCliCommand,
    ),
    ...wrapAll(sections?.previewNotes ?? [], width),
    ...guidanceLines(
      report,
      presentation,
      sections?.automaticFixes ?? [],
      width,
    ),
    ...maintenanceWarningLines(presentation?.warnings ?? [], width),
    ...deliveryFallbackLines(presentation, width),
  ];
}

export function renderText(
  report: ScanReport,
  options: TextRendererOptions,
): string {
  const repaired = reportForComparisonRepairs(report);
  const input: TextInput = {
    report: repaired,
    sanitized: validateReportDisplayStrings(repaired),
    width: Math.max(20, options.width),
    verbose: options.verbose === true,
  };
  const lines =
    options.presentation?.automatic === true
      ? automaticTextLines(input, options.presentation)
      : requestedTextLines(input, options.presentation);
  return `${styleTextLines(lines, options.color).join("\n")}\n`;
}
