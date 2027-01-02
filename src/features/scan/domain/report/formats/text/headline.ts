import { HEADINGS } from "#src/features/reports/index.js";
import { gatesCommit } from "#src/core/catalog/scan-mode.js";
import type { Finding } from "#src/core/findings/types.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { countNoun } from "#src/shared/count-label.js";
import { wrapPrefixedTerminalWords as wrapWords } from "#src/shared/text/cells.js";
import type { TerminalPresentation } from "#src/features/scan/domain/report/presentation.js";
import {
  noCompletedChecksText,
  blockedFindingLines,
  broadScopeSummaries,
  rangeCoverageSummaries,
  coverageLine,
  scanOutcomeDetail,
  scanOutcomeHeading,
  scanResultCountLine,
} from "#src/features/scan/domain/report/sections/check-coverage.js";
import {
  selectedChangesLine,
  scanSourceIdentityLine,
} from "#src/features/scan/domain/report/sections/source-identity.js";

function automaticCountLine(report: ScanReport): string {
  const { passed, warnings, failed } = report.summary;
  const checkLabel = countNoun(passed, "check");
  const blockingLabel = countNoun(failed, "finding");
  const warningLabel = countNoun(warnings, "finding");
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

export function headline(
  report: ScanReport,
  visible: readonly Finding[],
  width: number,
): string[] {
  const title = !gatesCommit(report.mode)
    ? scanOutcomeHeading(report)
    : report.outcome === "pass"
      ? HEADINGS.allowedPersonality
      : report.outcome === "blocked"
        ? HEADINGS.blockedPersonality
        : HEADINGS.scanIncomplete;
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

export function automaticHeadline(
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
