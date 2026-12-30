import { Text, type TextProps } from "ink";
import { colorProp, ZEDBEE_THEME, type ThemeTone } from "./theme.js";

/** Text in one theme color, or in the terminal's own color without color. */
export function TonedText({
  tone,
  color,
  ...text
}: Omit<TextProps, "color"> & {
  readonly tone: ThemeTone;
  readonly color: boolean;
}) {
  return <Text {...text} {...colorProp(color, ZEDBEE_THEME[tone])} />;
}
