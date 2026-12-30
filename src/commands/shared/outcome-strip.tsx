import { gatesCommit } from "../../catalog/scan-mode.js";
import {
  noCompletedChecksText,
  allowedScanDetail,
  blockedFindingLines,
  broadScopeSummaries,
  rangeCoverageSummaries,
  scanOutcomeDetail,
  scanOutcomeHeading,
  scanResultCountLine,
  coverageLine,
} from "../../reports/sections/check-coverage.js";
import { partialStagingLines } from "../../reports/sections/partial-staging.js";
import {
  selectedChangesLine,
  emptyChangesCopy,
  emptyStagedGuidance,
  scanSourceIdentityLine,
} from "../../reports/sections/source-identity.js";
import { Box, Text } from "ink";
import type { Finding } from "../../findings/types.js";
import type { ScanReport } from "../../scan/report.js";
import { terminalCellWidth } from "../../terminal/text/cells.js";
import { PixelBee } from "../../terminal/pixels/bee.js";
import { colorProp, ZEDBEE_THEME } from "../../terminal/theme.js";

function copyFor(
  report: ScanReport,
  narrow: boolean,
): readonly [string, string, string] {
  const { passed, warnings } = report.summary;
  const warningLabel = warnings === 1 ? "warning" : "warnings";
  if (report.outcome === "blocked") {
    return [
      gatesCommit(report.mode) ? "THAT STINGS" : scanOutcomeHeading(report),
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.outcome === "incomplete") {
    return [
      "SCAN INCOMPLETE",
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.changedFileCount === 0) {
    return [
      gatesCommit(report.mode) ? "BEE-UTIFUL" : scanOutcomeHeading(report),
      emptyChangesCopy(report),
      "0 passed · 0 warnings",
    ];
  }
  return [
    gatesCommit(report.mode) ? "BEE-UTIFUL" : scanOutcomeHeading(report),
    narrow && allowedScanDetail(report) === "All checks passed. Commit allowed."
      ? "Commit allowed."
      : allowedScanDetail(report),
    `${report.summary.passed === 0 && report.checks.every((check) => check.status !== "completed") ? noCompletedChecksText(report) : `${passed} passed`} · ${warnings} ${warningLabel} · ${coverageLine(report)}`,
  ];
}

function outcomeColor(report: ScanReport): string {
  if (report.outcome === "blocked") {
    return ZEDBEE_THEME.failure;
  }
  if (report.outcome === "incomplete") {
    return ZEDBEE_THEME.warning;
  }
  return ZEDBEE_THEME.pass;
}

function TrafficLight({
  report,
  color,
}: {
  report: ScanReport;
  color: boolean;
}) {
  const active =
    report.outcome === "blocked" ? 0 : report.outcome === "incomplete" ? 1 : 2;
  const colors = [
    ZEDBEE_THEME.failure,
    ZEDBEE_THEME.warning,
    ZEDBEE_THEME.pass,
  ];
  return (
    <Box flexDirection="column" marginRight={2}>
      {colors.map((light, index) => (
        <Text
          key={light}
          {...colorProp(color, index === active ? light : ZEDBEE_THEME.muted)}
        >
          ●
        </Text>
      ))}
    </Box>
  );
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
  const narrow = width < 96;
  const [headline, subline, counts] = copyFor(report, narrow);
  const sourceIdentity = scanSourceIdentityLine(report);
  const prefersMotion = width >= 80;
  const preferredBeeWidth = prefersMotion ? 53 : width >= 52 ? 20 : 0;
  const showBee =
    preferredBeeWidth > 0 &&
    (sourceIdentity === undefined ||
      width - 3 - preferredBeeWidth >= terminalCellWidth(sourceIdentity));
  const showMotion = showBee && prefersMotion;
  const beeWidth = showMotion ? 53 : showBee ? 20 : 0;
  const copyWidth = Math.max(1, width - 3 - beeWidth);
  const blocker = blockedFindingLines(report, findings, copyWidth);

  return (
    <Box width={width} flexDirection="row" flexWrap="nowrap">
      <TrafficLight report={report} color={color} />
      <Box flexDirection="column" width={copyWidth}>
        <Text bold {...colorProp(color, outcomeColor(report))}>
          {headline}
        </Text>
        {(blocker.length > 0 ? blocker : [subline]).map((line, index) => (
          <Text key={index} {...colorProp(color, ZEDBEE_THEME.primary)}>
            {line}
          </Text>
        ))}
        {selectedChangesLine(report) === undefined ? null : (
          <Text wrap="wrap">{selectedChangesLine(report)}</Text>
        )}
        {sourceIdentity === undefined ? null : (
          <Text {...colorProp(color, ZEDBEE_THEME.secondary)}>
            {sourceIdentity}
          </Text>
        )}
        <Text {...colorProp(color, ZEDBEE_THEME.secondary)}>{counts}</Text>
        {emptyStagedGuidance(report).map((line) => (
          <Text key={line} wrap="wrap">
            {line}
          </Text>
        ))}
        {partialStagingLines(report).map((line, index) => (
          <Text key={index} wrap="wrap">
            {line}
          </Text>
        ))}
        {(report.mode === "base"
          ? rangeCoverageSummaries(report)
          : broadScopeSummaries(report.checks)
        ).map((line) => (
          <Text
            key={line}
            wrap="wrap"
            {...colorProp(color, ZEDBEE_THEME.secondary)}
          >
            {line}
          </Text>
        ))}
      </Box>
      {showBee ? <PixelBee mirrored motion={showMotion} color={color} /> : null}
    </Box>
  );
}
