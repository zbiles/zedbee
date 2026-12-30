import type { ReactNode } from "react";
import { Box } from "ink";
import { BrandedCommandPanelRule } from "./branded-command-frame.js";

/** A panel's entries, with a rule between each pair. */
export function PanelItems<T>({
  items,
  itemKey,
  renderItem,
  width,
  color,
  ruleTone,
}: {
  readonly items: readonly T[];
  readonly itemKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number) => ReactNode;
  readonly width: number;
  readonly color: boolean;
  readonly ruleTone?: string;
}) {
  return items.map((item, index) => (
    <Box key={itemKey(item, index)} flexDirection="column">
      {renderItem(item, index)}
      {index < items.length - 1 ? (
        <BrandedCommandPanelRule
          width={width}
          color={color}
          {...(ruleTone === undefined ? {} : { tone: ruleTone })}
        />
      ) : null}
    </Box>
  ));
}
