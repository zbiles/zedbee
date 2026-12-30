import type { ReactNode } from "react";
import { Box } from "ink";
import { PixelBee, pixelBeeWidth } from "./pixels/bee.js";
import {
  PlainWordmark,
  PixelWordmark,
  pixelWordmarkHeight,
  pixelWordmarkWidth,
} from "./pixels/wordmark.js";
import { ZEDBEE_THEME } from "./theme.js";

const SOLID_BORDER = {
  top: "█",
  bottom: "█",
  left: "█",
  right: "█",
  topLeft: "█",
  topRight: "█",
  bottomLeft: "█",
  bottomRight: "█",
} as const;

const BEE_GAP = 2;

export interface BrandLayout {
  readonly width: number;
  readonly marginY: number;
  readonly compact: boolean;
  /** Plain letters, for frames too narrow for the pixel wordmark. */
  readonly plain: boolean;
  /** Plain letters on one line instead of stacked. */
  readonly inline: boolean;
  readonly showBee: boolean;
}

/** The width of the pixel wordmark and, when shown, the bee beside it. */
export function pixelBrandWidth(compact: boolean, showBee: boolean): number {
  return (
    pixelWordmarkWidth(compact) +
    (showBee ? BEE_GAP + pixelBeeWidth(compact) : 0)
  );
}

function brandHeight({ plain, inline, compact }: BrandLayout): number {
  if (!plain) return pixelWordmarkHeight(compact);
  return inline ? 1 : 3;
}

function BrandMark({
  layout,
  color,
}: {
  readonly layout: BrandLayout;
  readonly color: boolean;
}) {
  const { width, marginY, compact, plain, inline, showBee } = layout;
  const height = brandHeight(layout);
  return (
    <Box
      height={height}
      justifyContent="center"
      marginLeft={inline ? -1 : 0}
      marginY={marginY}
    >
      <Box position="relative" width={width} height={height}>
        {plain ? (
          <PlainWordmark color={color} inline={inline} />
        ) : (
          <PixelWordmark color={color} compact={compact} />
        )}
        {showBee ? (
          <Box
            position="absolute"
            left={pixelWordmarkWidth(compact) + BEE_GAP}
            top={0}
          >
            <PixelBee compact={compact} sparse color={color} />
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}

/** The solid double border around a screen, with the brand at its top. */
export function BrandFrame({
  width,
  color,
  brand,
  borderBackground,
  paddingLeft = 2,
  paddingRight = 1,
  children,
}: {
  readonly width: number;
  readonly color: boolean;
  readonly brand: BrandLayout;
  readonly borderBackground: string | undefined;
  readonly paddingLeft?: number;
  readonly paddingRight?: number;
  readonly children: ReactNode;
}) {
  const borderColor = color ? { borderColor: ZEDBEE_THEME.yellow } : {};
  return (
    <Box
      width={width}
      {...(color ? { backgroundColor: ZEDBEE_THEME.surface } : {})}
    >
      <Box
        flexDirection="column"
        width={width}
        borderStyle={SOLID_BORDER}
        {...borderColor}
        borderBackgroundColor={borderBackground}
      >
        <Box
          flexDirection="column"
          width={width - 2}
          borderStyle={SOLID_BORDER}
          borderTop={false}
          borderBottom={false}
          {...borderColor}
          paddingLeft={paddingLeft}
          paddingRight={paddingRight}
          paddingBottom={1}
        >
          <BrandMark layout={brand} color={color} />
          {children}
        </Box>
      </Box>
    </Box>
  );
}
