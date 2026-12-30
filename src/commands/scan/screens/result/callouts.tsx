import { Box } from "ink";
import type { ReportCalloutLine } from "../../../../reports/sections/callouts.js";
import { TonedText } from "../../../../terminal/toned-text.js";

const HEADINGS: ReadonlySet<string> = new Set([
  "AGENT GUIDANCE",
  "AGENT NEXT STEP",
  "COMPLETE REPORT",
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
        const heading = HEADINGS.has(line.value);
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
