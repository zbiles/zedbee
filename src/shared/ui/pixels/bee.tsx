import type { ReactNode } from "react";
import { Box, Text } from "ink";
import { BEE_GRID, mirrorBee, motionDashGrid } from "./bee-grid.js";
import {
  halfBlockGlyph,
  pairPixelRows,
  type PixelPair,
} from "./compact-pixels.js";
import { colorProp, ZEDBEE_THEME } from "../theme.js";

type Pixel = "0" | "w" | "y" | "b";

const MOTION_GAP = 1;

function pixelColor(pixel: Pixel): string {
  if (pixel === "w") {
    return ZEDBEE_THEME.wing;
  }
  if (pixel === "y") {
    return ZEDBEE_THEME.yellow;
  }
  return ZEDBEE_THEME.beeBlack;
}

export function pixelBeeWidth(compact: boolean): number {
  return BEE_GRID[0]!.length * (compact ? 1 : 2);
}

export function pixelBeeHeight(compact: boolean): number {
  return compact ? Math.ceil(BEE_GRID.length / 2) : BEE_GRID.length;
}

function PixelRow({ row, color }: { row: string; color: boolean }) {
  return (
    <Text>
      {[...row].map((pixel, index) =>
        pixel === "0" ? (
          <Text key={index}>{"  "}</Text>
        ) : (
          <Text key={index} {...colorProp(color, pixelColor(pixel as Pixel))}>
            ██
          </Text>
        ),
      )}
    </Text>
  );
}

function CompactPixel({
  top,
  bottom,
  color,
}: PixelPair & {
  color: boolean;
}) {
  const foreground = top !== "0" ? top : bottom;
  const mixed = top !== "0" && bottom !== "0" && top !== bottom;
  const glyph =
    color && mixed ? "▀" : halfBlockGlyph(top !== "0", bottom !== "0");
  return (
    <Text
      {...(color && foreground !== "0"
        ? { color: pixelColor(foreground as Pixel) }
        : {})}
      {...(color && mixed
        ? { backgroundColor: pixelColor(bottom as Pixel) }
        : {})}
    >
      {glyph}
    </Text>
  );
}

interface SparsePixelsProps {
  rows: readonly string[];
  left: number;
  color: boolean;
}

function SparsePixels({ rows, left, color }: SparsePixelsProps) {
  return rows.flatMap((row, rowIndex) =>
    [...row].flatMap((pixel, columnIndex) =>
      pixel === "0" ? (
        []
      ) : (
        <Box
          key={`${rowIndex}-${columnIndex}`}
          position="absolute"
          left={left + columnIndex * 2}
          top={rowIndex}
        >
          <Text {...colorProp(color, pixelColor(pixel as Pixel))}>██</Text>
        </Box>
      ),
    ),
  );
}

function CompactSparsePixels({ rows, left, color }: SparsePixelsProps) {
  return pairPixelRows(rows).flatMap((pairs, pairIndex) =>
    pairs.flatMap(({ top, bottom }, columnIndex) =>
      top === "0" && bottom === "0" ? (
        []
      ) : (
        <Box
          key={`${pairIndex}-${columnIndex}`}
          position="absolute"
          left={left + columnIndex}
          top={pairIndex}
        >
          <CompactPixel top={top} bottom={bottom} color={color} />
        </Box>
      ),
    ),
  );
}

interface BeePixels {
  readonly bee: readonly string[];
  /** The motion trail, when the bee moves. */
  readonly dashes: readonly string[] | undefined;
  readonly mirrored: boolean;
  readonly compact: boolean;
  readonly color: boolean;
}

/** Draws only the filled pixels, so the background shows between them. */
function SparseBee({ bee, dashes, mirrored, compact, color }: BeePixels) {
  const Pixels = compact ? CompactSparsePixels : SparsePixels;
  const beeWidth = pixelBeeWidth(compact);
  const trailWidth =
    dashes === undefined
      ? 0
      : MOTION_GAP + dashes[0]!.length * (compact ? 1 : 2);
  return (
    <Box
      position="relative"
      width={beeWidth + trailWidth}
      height={pixelBeeHeight(compact)}
    >
      <Pixels rows={bee} left={mirrored ? trailWidth : 0} color={color} />
      {dashes === undefined ? null : (
        <Pixels
          rows={dashes}
          left={mirrored ? 0 : beeWidth + MOTION_GAP}
          color={color}
        />
      )}
    </Box>
  );
}

function pixelLines(
  grid: readonly string[],
  compact: boolean,
  color: boolean,
): readonly ReactNode[] {
  if (!compact) return grid.map((row) => <PixelRow row={row} color={color} />);
  return pairPixelRows(grid).map((pairs) =>
    pairs.map(({ top, bottom }, column) => (
      <CompactPixel key={column} top={top} bottom={bottom} color={color} />
    )),
  );
}

/** Draws every cell, with the trail behind the bee. */
function SolidBee({ bee, dashes, mirrored, compact, color }: BeePixels) {
  const trailLines =
    dashes === undefined ? undefined : pixelLines(dashes, compact, color);
  return (
    <Box flexDirection="column">
      {pixelLines(bee, compact, color).map((line, index) => (
        <Box key={index} flexDirection="row">
          {trailLines !== undefined && mirrored ? (
            <>
              {trailLines[index]}
              <Text> </Text>
            </>
          ) : null}
          {line}
          {trailLines !== undefined && !mirrored ? (
            <>
              <Text> </Text>
              {trailLines[index]}
            </>
          ) : null}
        </Box>
      ))}
    </Box>
  );
}

export function PixelBee({
  mirrored = false,
  motion = false,
  motionPixel = "y",
  compact = false,
  sparse = false,
  color = true,
}: {
  mirrored?: boolean;
  motion?: boolean;
  motionPixel?: "y" | "w";
  compact?: boolean;
  sparse?: boolean;
  color?: boolean;
}) {
  const Bee = sparse ? SparseBee : SolidBee;
  return (
    <Bee
      bee={mirrored ? mirrorBee(BEE_GRID) : BEE_GRID}
      dashes={motion ? motionDashGrid(motionPixel) : undefined}
      mirrored={mirrored}
      compact={compact}
      color={color}
    />
  );
}
