import type { ReactNode } from "react";
import { Box } from "ink";
import { TonedText } from "./toned-text.js";

/** The keys a prompt answers to, shown below its actions. */
export function KeyHints({
  color,
  children,
}: {
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Box paddingX={2}>
      <TonedText tone="muted" color={color}>
        {children}
      </TonedText>
    </Box>
  );
}
