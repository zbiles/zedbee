import { Box } from "ink";
import type { Finding } from "../../../core/findings/types.js";
import { FindingEntry } from "./finding-entry.js";

export function FindingsList({
  findings,
  width,
  color,
  firstItemMarginTop = 1,
}: {
  findings: readonly Finding[];
  width: number;
  color: boolean;
  firstItemMarginTop?: number;
}) {
  return (
    <Box flexDirection="column" width={width}>
      {findings.map((finding, index) => (
        <FindingEntry
          key={finding.id}
          finding={finding}
          width={width}
          color={color}
          marginTop={index === 0 ? firstItemMarginTop : 1}
        />
      ))}
    </Box>
  );
}
