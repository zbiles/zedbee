const fixtureGraphemes = new Intl.Segmenter("en", {
  granularity: "grapheme",
});

export function fixtureTerminalWidth(value: string): number {
  let width = 0;
  for (const { segment } of fixtureGraphemes.segment(value)) {
    if (/\p{Extended_Pictographic}/u.test(segment)) {
      width += 2;
      continue;
    }
    for (const point of segment) {
      const codePoint = point.codePointAt(0)!;
      if (/\p{Mark}/u.test(point)) continue;
      width +=
        (codePoint >= 0x1100 && codePoint <= 0x115f) ||
        (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
        (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
        (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
        (codePoint >= 0xff01 && codePoint <= 0xff60) ||
        (codePoint >= 0xffe0 && codePoint <= 0xffe6)
          ? 2
          : 1;
    }
  }
  return width;
}
