import { presentIncompleteChecks } from "../../reports/sections/incomplete-checks.js";
import { Box, Text } from "ink";
import type { CheckResult } from "../../findings/types.js";
import type { ScanReport } from "../../scan/report.js";
import { colorProp, ZEDBEE_THEME } from "../../terminal/theme.js";
import {
  incompleteFieldTone,
  LabeledValue,
} from "../../terminal/labeled-value.js";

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
      <Text bold {...colorProp(color, ZEDBEE_THEME.warning)}>
        ⚠ INCOMPLETE CHECKS
      </Text>
      {incomplete.map(({ title, fields }, index) => (
        <Box key={index} flexDirection="column" width={width} marginTop={1}>
          <Text bold wrap="wrap" {...colorProp(color, ZEDBEE_THEME.warning)}>
            {title}
          </Text>
          {fields.map(({ label, value }, fieldIndex) => (
            <LabeledValue
              key={fieldIndex}
              label={label}
              value={value}
              width={width}
              color={color}
              tone={incompleteFieldTone(label)}
            />
          ))}
        </Box>
      ))}
    </Box>
  );
}
