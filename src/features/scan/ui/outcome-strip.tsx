import { type ScanReport } from "../../reports/index.js";
import { blockedFindingLines } from "../domain/report/sections/check-coverage.js";
import { scanSourceIdentityLine } from "../domain/report/sections/source-identity.js";
import { Box } from "ink";
import type { Finding } from "../../../core/findings/types.js";
import { terminalCellWidth } from "../../../shared/text/cells.js";
import { PixelBee } from "../../../shared/ui/pixels/bee.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { OutcomeSummary } from "./outcome-summary.js";
import { outcomeTone } from "../state/outcome-tone.js";
import { copyFor } from "../state/outcome-copy.js";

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
