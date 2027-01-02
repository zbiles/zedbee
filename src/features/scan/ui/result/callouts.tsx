import { HEADINGS } from "#src/features/reports/index.js";
import type { ReportCalloutLine } from "#src/features/scan/domain/report/sections/callouts.js";
import { Box } from "ink";
import { TonedText } from "#src/shared/ui/toned-text.js";

const CALLOUT_HEADINGS: ReadonlySet<string> = new Set([
  "AGENT GUIDANCE",
  "AGENT NEXT STEP",
  HEADINGS.completeReport,
  "REPORT UNAVAILABLE",
]);

export function Callouts({
  lines,
  width,
  color,
  paddingX = 1,
}: {
  readonly lines: readonly ReportCalloutLine[];
  readonly width: number;
  readonly color: boolean;
  readonly paddingX?: number;
}) {
  if (lines.length === 0) return null;
  return (
    <Box flexDirection="column" width={width} paddingX={paddingX} marginY={1}>
      {lines.map((line, index) => {
        if (line.kind !== "text") return null;
        const heading = CALLOUT_HEADINGS.has(line.value);
        return (
          <TonedText
            key={index}
            bold={heading}
            tone={heading ? "secondary" : "primary"}
            color={color}
          >
            {line.value === "" ? " " : line.value}
          </TonedText>
        );
      })}
    </Box>
  );
}
