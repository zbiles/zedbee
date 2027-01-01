type Equivalent = string | ((matched: string) => string);

const blank = (text: string) => " ".repeat(text.length);

/**
 * Everyday Python the pinned parser does not know, with an equivalent of the
 * same length that it does. None of them adds or removes a decision. A match
 * inside a string or comment is harmless, since scoring reads neither.
 */
const EQUIVALENTS: readonly (readonly [RegExp, Equivalent])[] = [
  // `360.` is a number, not the start of a member access.
  [/(?<![\w.])(\d[\d_]*)\.(?![\w.])/gu, "$1 "],
  // `yield` alone is an expression, like `None`.
  [/\byield\b(?=[ \t]*(?:[#;,)\]}\r\n]|$))/gu, "None "],
  // `with (` may open a group or an expression. The parser follows both, and
  // drops the right one when the brackets hold a lot. A sign settles it.
  [/\bwith (?=[ \t]*\()/gu, "with-"],
  // No name given by `as` is scored, and a signed group cannot hold one.
  [/\bas\b(?:[ \t]+[\p{L}\p{N}_.]+)?/gu, blank],
  // A starred item is only known in some of the places it is allowed.
  [/(?<=[,([{]\s*|(?::|\b(?:for|in)\b)[ \t]*)\*(?=[\p{L}_([{])/gu, " "],
  // `case Name():` asks for a class, like `case Name:` reads a name.
  [/^[ \t]*case\b.*\(\)/gmu, (line) => line.replaceAll("()", "  ")],
];

/** The source to parse for scoring, with every line and column kept. */
export function familiarSyntax(source: string): string {
  return EQUIVALENTS.reduce(
    (text, [pattern, equivalent]) =>
      typeof equivalent === "string"
        ? text.replace(pattern, equivalent)
        : text.replace(pattern, equivalent),
    // Ruff does not count a byte order mark as a column either.
    source.replace(/^\uFEFF/u, ""),
  );
}
