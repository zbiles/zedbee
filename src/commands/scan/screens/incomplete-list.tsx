import { Box } from "ink";
import type { CheckResult } from "../../../core/findings/types.js";
import { presentIncompleteChecks } from "../../../reports/sections/incomplete-checks.js";
import type { ScanReport } from "../../../scan/report.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { IncompleteCheckEntry } from "./incomplete-check-entry.js";

export function IncompleteList({
  checks,
  comparison,
  width,
  color,
}: {
  checks: readonly CheckResult[];
  comparison?: Pick<ScanReport, "mode" | "mergeParents">;
  width: number;
  color: boolean;
}) {
  const incomplete = presentIncompleteChecks(checks, comparison);
  if (incomplete.length === 0) return null;

  return (
    <Box flexDirection="column" width={width} marginTop={1}>
      <TonedText bold tone="warning" color={color}>
        ⚠ INCOMPLETE CHECKS
      </TonedText>
      {incomplete.map(({ title, fields }, index) => (
        <IncompleteCheckEntry
          key={index}
          title={title}
          fields={fields}
          width={width}
          color={color}
          marginTop={1}
        />
      ))}
    </Box>
  );
}
