import { Box } from "ink";
import type { IncompleteCheckPresentation } from "../domain/report/sections/incomplete-checks.js";
import { LabeledValue } from "../../../shared/ui/labeled-value.js";
import { ZEDBEE_THEME } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";

/** Fields that say what failed and how to fix it stand out. */
function fieldTone(label: string): string {
  return label === "Issue" || label === "Fix"
    ? ZEDBEE_THEME.primary
    : ZEDBEE_THEME.secondary;
}

export function IncompleteCheckEntry({
  title,
  fields,
  width,
  color,
  boldLabels = false,
  marginTop,
}: {
  readonly title: string;
  readonly fields: IncompleteCheckPresentation["fields"];
  readonly width: number;
  readonly color: boolean;
  readonly boldLabels?: boolean;
  readonly marginTop: number;
}) {
  return (
    <Box flexDirection="column" width={width} marginTop={marginTop}>
      <TonedText bold tone="warning" color={color}>
        {title}
      </TonedText>
      {fields.map(({ label, value }, index) => (
        <LabeledValue
          key={index}
          bold={boldLabels}
          label={label}
          value={value}
          width={width}
          color={color}
          tone={fieldTone(label)}
        />
      ))}
    </Box>
  );
}
