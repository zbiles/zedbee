/**
 * Everyday Python the pinned parser does not know, with an equivalent of the
 * same length that it does. None of them adds or removes a decision. A match
 * inside a string or comment is harmless, since scoring reads neither.
 */
const EQUIVALENTS: readonly (readonly [RegExp, string])[] = [
  // `360.` is a number, not the start of a member access.
  [/(?<![\w.])(\d[\d_]*)\.(?![\w.])/gu, "$1 "],
  // `yield` alone is an expression, like `None`.
  [/\byield\b(?=[ \t]*(?:[#;,)\]}\r\n]|$))/gu, "None "],
  // `with open() as (a, b):` reads as a call when `as` is left out.
  [/\bas\b(?=\s*[([])/gu, "  "],
];

/** The source to parse for scoring, with every line and column kept. */
export function familiarSyntax(source: string): string {
  return EQUIVALENTS.reduce(
    (text, [pattern, equivalent]) => text.replace(pattern, equivalent),
    // Ruff does not count a byte order mark as a column either.
    source.replace(/^\uFEFF/u, ""),
  );
}
