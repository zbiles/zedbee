import { HEADINGS } from "../../../../reports/headings.js";
import { Box } from "ink";
import type { TerminalPresentation } from "../../../../reports/presentation.js";
import {
  blockedFindingLines,
  coverageLine,
  noCompletedChecksText,
  scanOutcomeDetail,
  scanOutcomeHeading,
  skippedCheckSummaries,
} from "../../../../reports/sections/check-coverage.js";
import type { ScanReport } from "../../../../scan/report.js";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { OutcomeSummary } from "../../../shared/outcome-summary.js";
import { countNoun, countLabel } from "../../../../shared/count-label.js";

const OUTCOME_SYMBOLS: Readonly<Record<ScanReport["outcome"], string>> = {
  pass: "✓",
  blocked: "×",
  incomplete: "!",
};

function countLine(report: ScanReport): string {
  const { passed, failed, warnings } = report.summary;
  const findingLabel = (count: number) => countNoun(count, "finding");
  const passedText =
    passed === 0 && report.checks.every((check) => check.status !== "completed")
      ? noCompletedChecksText(report)
      : `${countLabel(passed, "check")} passed`;
  return `${passedText} · ${failed} blocking ${findingLabel(failed)} · ${warnings} warning ${findingLabel(warnings)}`;
}

function SkippedChecks({
  report,
  color,
}: {
  readonly report: ScanReport;
  readonly color: boolean;
}) {
  const skipped = skippedCheckSummaries(report.checks);
  if (skipped.length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <TonedText bold tone="secondary" color={color}>
        SKIPPED CHECKS
      </TonedText>
      {skipped.map((line) => (
        <TonedText key={line} tone="secondary" color={color}>
          {line}
        </TonedText>
      ))}
    </Box>
  );
}

export function OutcomePanel({
  report,
  presentation,
  width,
  color,
}: {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
}) {
  const blocker = blockedFindingLines(report, presentation.findings, width - 6);
  return (
    <BrandedCommandPanel
      title={HEADINGS.scanResult}
      width={width}
      color={color}
    >
      <Box flexDirection="column" width={width} paddingX={2} paddingY={1}>
        <OutcomeSummary
          report={report}
          heading={`${OUTCOME_SYMBOLS[report.outcome]} ${scanOutcomeHeading(report)}`}
          details={
            blocker.length > 0 ? blocker : [scanOutcomeDetail(report, true)]
          }
          counts={`${countLine(report)} · ${coverageLine(report)}`}
          color={color}
        />
        <SkippedChecks report={report} color={color} />
        {presentation.abbreviated ? (
          <TonedText tone="secondary" color={color}>
            Showing {presentation.findings.length} of{" "}
            {presentation.totalFindingCount} findings.
          </TonedText>
        ) : null}
      </Box>
    </BrandedCommandPanel>
  );
}
