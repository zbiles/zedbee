import { SOURCE_PLACEHOLDER } from "#src/core/findings/diagnostic-redaction.js";
import { escapeRegExp } from "#src/shared/escape-regexp.js";

/** Stands for text or a long number left out of a type. */
export const HIDDEN_VALUE = "…";

// Each part ends where the next can begin in only one way, so a long value that
// does not match is refused quickly.
const TEXT = String.raw`"(?:[^"\\]|\\.)*"`;
const NUMBER = String.raw`\d+(?:-\d+)?(?![\p{L}\p{N}_$])`;
const WORD = String.raw`[\p{L}_$][\p{L}\p{N}_$]*(?![\p{L}\p{N}_$])`;
const MARK = "[.<>|&()[\\]{}:;,?= ]";
const NAME_OR_TYPE = new RegExp(
  `^(?:${TEXT}|${NUMBER}|${WORD}|${MARK})+$`,
  "u",
);
const HIDDEN_PARTS = new RegExp(`(${TEXT})|(${WORD})|(${NUMBER})`, "gu");
const WORD_PAIR = new RegExp(`(${WORD}) +(?=(${WORD}))`, "gu");

const SHORT_NUMBER = /^\d{1,3}(?:-\d{1,3})?$/u;

/** Words that may stand beside another word in a type. */
const TYPE_KEYWORDS: ReadonlySet<string> = new Set([
  "abstract",
  "asserts",
  "extends",
  "in",
  "infer",
  "is",
  "keyof",
  "new",
  "readonly",
  "typeof",
  "unique",
]);

function hasProse(value: string): boolean {
  return [...value.matchAll(WORD_PAIR)].some(
    ([, first = "", second = ""]) =>
      !TYPE_KEYWORDS.has(first) && !TYPE_KEYWORDS.has(second),
  );
}

/**
 * Returns a name or type with its text and long numbers hidden. Anything else,
 * such as prose, a path or code, gives undefined.
 */
function reviewedValue(value: string): string | undefined {
  if (!NAME_OR_TYPE.test(value)) return undefined;
  const shown = value.replace(
    HIDDEN_PARTS,
    (part, text?: string, word?: string) => {
      if (text !== undefined) return `"${HIDDEN_VALUE}"`;
      return word !== undefined || SHORT_NUMBER.test(part)
        ? part
        : HIDDEN_VALUE;
    },
  );
  return hasProse(shown) ? undefined : shown;
}

function reviewedSubstitution(value: string): string | undefined {
  const [, article, quoted] =
    /^((?:a\(n\) |an? )?)`([^`]+)`$/u.exec(value) ?? [];
  if (quoted === undefined) return reviewedValue(value);
  const reviewed = reviewedValue(quoted);
  return reviewed === undefined ? undefined : `${article}\`${reviewed}\``;
}

/**
 * Fills an analyzer's own sentence with the names and types of the original
 * message. Gives undefined when any of them is not clearly a name or a type.
 */
export function fillReviewedTemplate(
  template: string,
  original: string,
): string | undefined {
  const parts = template.split(SOURCE_PLACEHOLDER);
  if (parts.length === 1) return undefined;
  const values = new RegExp(`^${parts.map(escapeRegExp).join("(.+?)")}$`, "u")
    .exec(original.replace(/\s+/gu, " ").trim())
    ?.slice(1);
  if (values === undefined) return undefined;
  let message = parts[0]!;
  for (const [index, value] of values.entries()) {
    const reviewed = reviewedSubstitution(value);
    if (reviewed === undefined) return undefined;
    message += reviewed + parts[index + 1]!;
  }
  return message;
}
