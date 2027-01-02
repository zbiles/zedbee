/** The offset at which each line of a text begins, counting lines as Git does. */
export function lineStarts(text: string): readonly number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

/** Line starts as ESLint counts them, which JavaScript's own rules decide. */
export function scriptLineStarts(text: string): readonly number[] {
  return [
    0,
    ...Array.from(
      text.matchAll(/\r\n|[\n\r\u2028\u2029]/gu),
      ({ index, 0: lineBreak }) => index + lineBreak.length,
    ),
  ];
}

/** The one-based line containing an offset, given its text's line starts. */
export function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle;
  }
  return low + 1;
}
