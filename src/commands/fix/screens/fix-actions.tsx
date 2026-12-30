import type { RefObject } from "react";
import { Box, Text, type DOMElement } from "ink";
import { ActionButton } from "../../../shared/ui/action-button.js";
import { KeyHints } from "../../../shared/ui/key-hints.js";

export function FixActions({
  hasApplicableFixes,
  focus,
  activeTargetRef,
  width,
  color,
}: {
  readonly hasApplicableFixes: boolean;
  readonly focus: number;
  readonly activeTargetRef: RefObject<DOMElement | null>;
  readonly width: number;
  readonly color: boolean;
}) {
  const compact = width < 48;
  const button = { activeTargetRef, color };
  return (
    <Box flexDirection="column" width={width}>
      <Box justifyContent="center">
        {hasApplicableFixes ? (
          <>
            <ActionButton
              label="APPLY FIXES"
              focused={focus === 0}
              compact={compact}
              {...button}
            />
            <Box width={compact ? 1 : 3} />
            <ActionButton
              label="CANCEL"
              focused={focus === 1}
              compact={compact}
              {...button}
            />
          </>
        ) : (
          <ActionButton label="CLOSE" focused {...button} />
        )}
      </Box>
      <Text> </Text>
      <KeyHints color={color}>
        {hasApplicableFixes
          ? "Tab/←→ Focus · Space/Enter Activate · Esc Cancel · PgUp/PgDn Scroll · Shift+drag Select text"
          : "Space/Enter Close · Esc Close · PgUp/PgDn Scroll · Shift+drag Select text"}
      </KeyHints>
      <Text> </Text>
    </Box>
  );
}
