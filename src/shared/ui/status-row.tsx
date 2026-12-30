import { Box, Text } from "ink";
import type { ThemeTone } from "./theme.js";
import { TonedText } from "./toned-text.js";

/** A label on the left and its status on the right, with an optional icon. */
export function StatusRow({
  icon,
  label,
  labelTone = "primary",
  status,
  statusTone,
  bold = false,
  color,
}: {
  readonly icon?: string;
  readonly label: string;
  readonly labelTone?: ThemeTone;
  readonly status: string;
  readonly statusTone: ThemeTone;
  readonly bold?: boolean;
  readonly color: boolean;
}) {
  return (
    <Box paddingX={2}>
      {icon === undefined ? null : (
        <Box width={3} flexShrink={0} justifyContent="center">
          <TonedText bold={bold} tone={statusTone} color={color}>
            {icon}
          </TonedText>
        </Box>
      )}
      <TonedText bold={bold} tone={labelTone} color={color}>
        {label}
      </TonedText>
      <Box flexGrow={1} minWidth={1}>
        <Text> </Text>
      </Box>
      <TonedText bold={bold} tone={statusTone} color={color}>
        {status}
      </TonedText>
    </Box>
  );
}
