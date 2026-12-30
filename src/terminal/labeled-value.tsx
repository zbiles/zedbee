import { Box, Text } from "ink";
import { colorProp, ZEDBEE_THEME } from "./theme.js";

export function LabeledValue({
  label,
  value,
  width,
  color,
  tone = ZEDBEE_THEME.primary,
  bold = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly width: number;
  readonly color: boolean;
  readonly tone?: string;
  readonly bold?: boolean;
}) {
  const prefix = `${label}: `;
  const prefixWidth = Array.from(prefix).length;
  return (
    <Box width={width}>
      <Box width={prefixWidth} flexShrink={0}>
        <Text bold={bold} {...colorProp(color, tone)}>
          {prefix}
        </Text>
      </Box>
      <Box width={Math.max(1, width - prefixWidth)} flexDirection="column">
        <Text wrap="wrap" {...colorProp(color, tone)}>
          {value}
        </Text>
      </Box>
    </Box>
  );
}

/** Incomplete-check fields that say what failed and how to fix it stand out. */
export function incompleteFieldTone(label: string): string {
  return label === "Issue" || label === "Fix"
    ? ZEDBEE_THEME.primary
    : ZEDBEE_THEME.secondary;
}
