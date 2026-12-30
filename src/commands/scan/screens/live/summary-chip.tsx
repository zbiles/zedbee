import { Box, Text } from "ink";
import {
  PixelClock,
  pixelClockRows,
  pixelTextRows,
  type PixelLabel,
} from "../../../../shared/ui/pixels/clock.js";
import { ZEDBEE_THEME, type ThemeTone } from "../../../../shared/ui/theme.js";

interface SummaryChipProps {
  readonly count: number;
  readonly label: PixelLabel;
  readonly width: number;
}

/** Without a background color, brackets mark the chip's edges. */
function BracketedChip({ count, label, width }: SummaryChipProps) {
  const interiorWidth = Math.max(0, width - 2);
  const framedRow = (value: string): string => {
    const clipped = value.slice(0, interiorWidth);
    const remaining = Math.max(0, interiorWidth - clipped.length);
    const left = Math.floor(remaining / 2);
    const right = remaining - left;
    return `[${" ".repeat(left)}${clipped}${" ".repeat(right)}]`;
  };
  return (
    <Text bold>
      {["", ...pixelClockRows(String(count)), label, ""]
        .map(framedRow)
        .join("\n")}
    </Text>
  );
}

export function SummaryChip({
  tone,
  color,
  ...chip
}: SummaryChipProps & {
  readonly tone: ThemeTone;
  readonly color: boolean;
}) {
  if (!color) return <BracketedChip {...chip} />;
  const { count, label, width } = chip;
  const countRows = pixelClockRows(String(count));
  const labelRows = pixelTextRows(label);
  const usePixelLabel = (labelRows[0]?.length ?? 0) <= width;
  return (
    <Box
      width={width}
      height={countRows.length + (usePixelLabel ? labelRows.length : 1) + 2}
      flexDirection="column"
      alignItems="center"
      backgroundColor={ZEDBEE_THEME[tone]}
    >
      <Box height={1} />
      <PixelClock value={String(count)} color tone={ZEDBEE_THEME.beeBlack} />
      <Text bold color={ZEDBEE_THEME.beeBlack}>
        {usePixelLabel ? labelRows.join("\n") : label}
      </Text>
      <Box height={1} />
    </Box>
  );
}
