import type { ReactNode, RefObject } from "react";
import { Box, type DOMElement } from "ink";
import { TonedText } from "./toned-text.js";

export function focusMarker(focused: boolean): string {
  return focused ? "➜" : " ";
}

export function choiceMark(selected: boolean): string {
  return selected ? "[✽]" : "[ ]";
}

export function yesNoChoice(yes: boolean, yesLabel = "Yes"): string {
  return `${choiceMark(yes)} ${yesLabel}  ${choiceMark(!yes)} No`;
}

/** One option of a list: the focus marker, its mark and its label. */
export function ChoiceRow({
  focused,
  selected,
  activeTargetRef,
  color,
  children,
}: {
  readonly focused: boolean;
  readonly selected: boolean;
  readonly activeTargetRef: RefObject<DOMElement | null>;
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Box ref={focused ? activeTargetRef : undefined}>
      <TonedText tone={focused ? "yellow" : "secondary"} color={color}>
        {focusMarker(focused)} {choiceMark(selected)} {children}
      </TonedText>
    </Box>
  );
}
