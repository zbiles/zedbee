import type { RefObject } from "react";
import { Box, type DOMElement } from "ink";
import { ActionButton } from "../../../shared/ui/action-button.js";

export function InitActionButton({
  label,
  focused,
  activeTargetRef,
  color,
}: {
  readonly label: string;
  readonly focused: boolean;
  readonly activeTargetRef?: RefObject<DOMElement | null>;
  readonly color: boolean;
}) {
  return (
    <Box justifyContent="center" paddingX={2}>
      <ActionButton
        label={label}
        focused={focused}
        {...(activeTargetRef === undefined ? {} : { activeTargetRef })}
        color={color}
      />
    </Box>
  );
}
