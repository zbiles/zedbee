import type {
  ExactFileFixCandidate,
  TextReplacement,
} from "../../../core/checks/contract/fix-candidate.js";
import type { WorkingFilePreview } from "../contract/types.js";

/**
 * What a fix really changes. ESLint pads a fix with the code around it, so the
 * same fix can have another range once a neighboring line is edited.
 */
function changeKey(
  source: string,
  { start, end, replacement }: TextReplacement,
): string {
  const replaced = source.slice(start, end);
  const shorter = Math.min(replaced.length, replacement.length);
  let before = 0;
  while (before < shorter && replaced[before] === replacement[before])
    before += 1;
  let after = 0;
  while (
    after < shorter - before &&
    replaced.at(-1 - after) === replacement.at(-1 - after)
  )
    after += 1;
  const inserted = replacement.slice(before, replacement.length - after);
  let from = start + before;
  let to = end - after;
  // Removing any one of several equal characters gives the same text.
  while (
    inserted === "" &&
    from < to &&
    from > 0 &&
    source[from - 1] === source[to - 1]
  ) {
    from -= 1;
    to -= 1;
  }
  return JSON.stringify([from, to, inserted]);
}

/** Tells whether the same rules offer a fix for the text on disk too. */
export function offeredOnWorkingText(
  { baseSource, working }: ExactFileFixCandidate,
  preview: WorkingFilePreview | undefined,
): (fix: TextReplacement) => boolean {
  if (preview?.content === baseSource) return () => true;
  if (preview === undefined || working?.sha256 !== preview.sha256)
    return () => false;
  const offered = new Set(
    working.fixes.map((fix) => changeKey(preview.content, fix)),
  );
  return (fix) => offered.has(changeKey(preview.content, fix));
}
