import type { ReactNode } from "react";
import { Box, Text } from "ink";
import {
  BrandFrame,
  pixelBrandWidth,
  type BrandLayout,
} from "./brand-frame.js";
import { ZEDBEE_THEME } from "./theme.js";

export function brandedCommandContentWidth(width: number): number {
  return Math.max(1, width - 9);
}

export function BrandedCommandPanelRule({
  width,
  color,
  tone = ZEDBEE_THEME.border,
}: {
  readonly width: number;
  readonly color: boolean;
  readonly tone?: string;
}) {
  return (
    <Box marginX={-1}>
      <Text {...(color ? { color: ZEDBEE_THEME.border } : {})}>├</Text>
      <Text {...(color ? { color: tone } : {})}>
        {"─".repeat(Math.max(1, width - 2))}
      </Text>
      <Text {...(color ? { color: ZEDBEE_THEME.border } : {})}>┤</Text>
    </Box>
  );
}

export function BrandedCommandPanel({
  title,
  width,
  color,
  minHeight,
  children,
}: {
  readonly title: string;
  readonly width: number;
  readonly color: boolean;
  readonly minHeight?: number;
  readonly children: ReactNode;
}) {
  return (
    <Box
      flexDirection="column"
      width={width}
      borderStyle="single"
      {...(minHeight === undefined ? {} : { minHeight })}
      {...(color
        ? {
            borderColor: ZEDBEE_THEME.border,
            borderBackgroundColor: ZEDBEE_THEME.surface,
          }
        : {})}
    >
      <Box paddingX={2}>
        <Text {...(color ? { color: ZEDBEE_THEME.muted } : {})}>{title}</Text>
      </Box>
      <BrandedCommandPanelRule width={width} color={color} />
      {children}
    </Box>
  );
}

/** Shows as much of the brand as fits: with the bee, without it, or plain. */
function brandLayout(width: number, frameWidth: number): BrandLayout {
  const compact = width < 129;
  const available = Math.max(1, frameWidth - 7);
  const plain = pixelBrandWidth(compact, false) > available;
  const showBee = !plain && pixelBrandWidth(compact, true) <= available;
  const inline = plain && available >= 12;
  return {
    width: plain
      ? Math.min(available, inline ? 12 : 6)
      : pixelBrandWidth(compact, showBee),
    marginY: 2,
    compact,
    plain,
    inline,
    showBee,
  };
}

export function BrandedCommandFrame({
  width,
  color,
  children,
}: {
  readonly width: number;
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  const frameWidth = Math.max(1, width - 2);
  return (
    <Box width={width} paddingLeft={1} paddingRight={1} paddingTop={2}>
      <BrandFrame
        width={frameWidth}
        color={color}
        brand={brandLayout(width, frameWidth)}
        borderBackground={color ? ZEDBEE_THEME.surface : undefined}
      >
        {children}
      </BrandFrame>
    </Box>
  );
}
