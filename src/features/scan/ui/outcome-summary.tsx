import { Text } from "ink";
import type { ScanReport } from "#src/features/reports/index.js";
import {
  broadScopeSummaries,
  rangeCoverageSummaries,
} from "../domain/report/sections/check-coverage.js";
import { partialStagingLines } from "../domain/report/sections/partial-staging.js";
import {
  emptyStagedGuidance,
  scanSourceIdentityLine,
  selectedChangesLine,
} from "../domain/report/sections/source-identity.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { outcomeTone } from "../state/outcome-tone.js";

/** The outcome, what was scanned, the counts and what they leave out. */
export function OutcomeSummary({
  report,
  heading,
  details,
  counts,
  color,
}: {
  readonly report: ScanReport;
  readonly heading: string;
  readonly details: readonly string[];
  readonly counts: string;
  readonly color: boolean;
}) {
  const selectedChanges = selectedChangesLine(report);
  const sourceIdentity = scanSourceIdentityLine(report);
  const scopeSummaries =
    report.mode === "base"
      ? rangeCoverageSummaries(report)
      : broadScopeSummaries(report.checks);
  return (
    <>
      <TonedText bold tone={outcomeTone(report)} color={color}>
        {heading}
      </TonedText>
      {details.map((line, index) => (
        <TonedText key={`detail:${index}`} tone="primary" color={color}>
          {line}
        </TonedText>
      ))}
      {selectedChanges === undefined ? null : <Text>{selectedChanges}</Text>}
      {sourceIdentity === undefined ? null : (
        <TonedText tone="secondary" color={color}>
          {sourceIdentity}
        </TonedText>
      )}
      <TonedText tone="secondary" color={color}>
        {counts}
      </TonedText>
      {[...emptyStagedGuidance(report), ...partialStagingLines(report)].map(
        (line, index) => (
          <Text key={`staging:${index}`}>{line}</Text>
        ),
      )}
      {scopeSummaries.map((line) => (
        <TonedText key={line} tone="secondary" color={color}>
          {line}
        </TonedText>
      ))}
    </>
  );
}
