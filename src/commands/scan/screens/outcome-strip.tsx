import { HEADINGS } from "../../../reports/headings.js";
import { gatesCommit } from "../../../core/catalog/scan-mode.js";
import {
  noCompletedChecksText,
  allowedScanDetail,
  blockedFindingLines,
  scanOutcomeDetail,
  scanOutcomeHeading,
  scanResultCountLine,
  coverageLine,
} from "../../../reports/sections/check-coverage.js";
import {
  emptyChangesCopy,
  scanSourceIdentityLine,
} from "../../../reports/sections/source-identity.js";
import { Box } from "ink";
import type { Finding } from "../../../core/findings/types.js";
import type { ScanReport } from "../../../scan/report.js";
import { terminalCellWidth } from "../../../shared/ui/text/cells.js";
import { PixelBee } from "../../../shared/ui/pixels/bee.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { OutcomeSummary, outcomeTone } from "../../shared/outcome-summary.js";
import { countNoun } from "../../../shared/count-label.js";

function copyFor(
  report: ScanReport,
  narrow: boolean,
): readonly [string, string, string] {
  const { passed, warnings } = report.summary;
  const warningLabel = countNoun(warnings, "warning");
  if (report.outcome === "blocked") {
    return [
      gatesCommit(report.mode)
        ? HEADINGS.blockedPersonality
        : scanOutcomeHeading(report),
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.outcome === "incomplete") {
    return [
      HEADINGS.scanIncomplete,
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.changedFileCount === 0) {
    return [
      gatesCommit(report.mode)
        ? HEADINGS.allowedPersonality
        : scanOutcomeHeading(report),
      emptyChangesCopy(report),
      "0 passed · 0 warnings",
    ];
  }
  return [
    gatesCommit(report.mode)
      ? HEADINGS.allowedPersonality
      : scanOutcomeHeading(report),
    narrow && allowedScanDetail(report) === "All checks passed. Commit allowed."
      ? "Commit allowed."
      : allowedScanDetail(report),
    `${report.summary.passed === 0 && report.checks.every((check) => check.status !== "completed") ? noCompletedChecksText(report) : `${passed} passed`} · ${warnings} ${warningLabel} · ${coverageLine(report)}`,
  ];
}

function TrafficLight({
  report,
  color,
}: {
  report: ScanReport;
  color: boolean;
}) {
  const active = outcomeTone(report);
  return (
    <Box flexDirection="column" marginRight={2}>
      {(["failure", "warning", "pass"] as const).map((light) => (
        <TonedText
          key={light}
          tone={light === active ? light : "muted"}
          color={color}
        >
          ●
        </TonedText>
      ))}
    </Box>
  );
}

/** The bee flies when there is room, and never squeezes the source line. */
function beeLayout(
  width: number,
  sourceIdentity: string | undefined,
): { readonly width: number; readonly motion: boolean } {
  const motion = width >= 80;
  const beeWidth = motion ? 53 : width >= 52 ? 20 : 0;
  const fits =
    sourceIdentity === undefined ||
    width - 3 - beeWidth >= terminalCellWidth(sourceIdentity);
  return fits ? { width: beeWidth, motion } : { width: 0, motion: false };
}

export function OutcomeStrip({
  report,
  width,
  color,
  findings = report.summary.findings,
}: {
  report: ScanReport;
  findings?: readonly Finding[];
  width: number;
  color: boolean;
}) {
  const [headline, subline, counts] = copyFor(report, width < 96);
  const bee = beeLayout(width, scanSourceIdentityLine(report));
  const copyWidth = Math.max(1, width - 3 - bee.width);
  const blocker = blockedFindingLines(report, findings, copyWidth);

  return (
    <Box width={width} flexDirection="row" flexWrap="nowrap">
      <TrafficLight report={report} color={color} />
      <Box flexDirection="column" width={copyWidth}>
        <OutcomeSummary
          report={report}
          heading={headline}
          details={blocker.length > 0 ? blocker : [subline]}
          counts={counts}
          color={color}
        />
      </Box>
      {bee.width > 0 ? (
        <PixelBee mirrored motion={bee.motion} color={color} />
      ) : null}
    </Box>
  );
}
