import type { RefObject } from "react";
import { Box, Text, type DOMElement } from "ink";
import { ZEDBEE_THEME } from "./theme.js";

function ActionButtonFace({
  label,
  focused,
  padding,
  color,
}: {
  label: string;
  focused: boolean;
  padding: number;
  color: boolean;
}) {
  return (
    <Box
      borderStyle="single"
      paddingX={padding}
      {...(color
        ? {
            borderColor: ZEDBEE_THEME.yellow,
            borderBackgroundColor: focused
              ? ZEDBEE_THEME.yellow
              : ZEDBEE_THEME.surface,
            backgroundColor: focused
              ? ZEDBEE_THEME.yellow
              : ZEDBEE_THEME.surface,
          }
        : {})}
    >
      <Text
        bold
        inverse={!color && focused}
        {...(color
          ? {
              color: focused ? ZEDBEE_THEME.beeBlack : ZEDBEE_THEME.wordmark,
              backgroundColor: focused
                ? ZEDBEE_THEME.yellow
                : ZEDBEE_THEME.surface,
            }
          : {})}
      >
        {label}
      </Text>
    </Box>
  );
}

export function ActionButton({
  label,
  focused,
  activeTargetRef,
  compact = false,
  color,
}: {
  readonly label: string;
  readonly focused: boolean;
  readonly activeTargetRef?: RefObject<DOMElement | null>;
  readonly compact?: boolean;
  readonly color: boolean;
}) {
  return (
    <Box ref={focused ? activeTargetRef : undefined}>
      <ActionButtonFace
        label={label}
        focused={focused}
        padding={compact ? 1 : 2}
        color={color}
      />
    </Box>
  );
}
