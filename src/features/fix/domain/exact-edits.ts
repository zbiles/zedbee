import { LIMITS } from "../../../shared/settings/limits.js";
import { diffChars } from "diff";
import type { ExactFixEdit } from "../../../core/checks/contract/fix-candidate.js";

export function exactFixesOverlap(
  left: ExactFixEdit,
  right: ExactFixEdit,
): boolean {
  if (left.start === left.end && right.start === right.end)
    return left.start === right.start;
  if (left.start === left.end)
    return left.start > right.start && left.start < right.end;
  if (right.start === right.end)
    return right.start > left.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

/** Marks every participating edit in O(E log E), including duplicate insertions. */
export function overlappingExactEdits(
  edits: readonly ExactFixEdit[],
): ReadonlySet<ExactFixEdit> {
  const conflicts = new Set<ExactFixEdit>();
  let longest: ExactFixEdit | undefined;
  let insertion: ExactFixEdit | undefined;
  for (const edit of [...edits].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    if (edit.start === edit.end) {
      if (insertion?.start === edit.start) {
        conflicts.add(insertion);
        conflicts.add(edit);
      }
      insertion = edit;
      if (longest !== undefined && exactFixesOverlap(longest, edit)) {
        conflicts.add(longest);
        conflicts.add(edit);
      }
    } else {
      if (longest !== undefined && longest.end > edit.start) {
        conflicts.add(longest);
        conflicts.add(edit);
      }
      if (longest === undefined || edit.end > longest.end) longest = edit;
    }
  }
  return conflicts;
}

/** Text both versions share, and where it starts in the working file. */
interface UnchangedSpan {
  readonly start: number;
  readonly end: number;
  readonly working: number;
}

interface MappedEdit {
  readonly start: number;
  readonly end: number;
  /** The working text already has the replacement at this place. */
  readonly isApplied: boolean;
}

interface ExactEditMapping {
  mapEdit(edit: ExactFixEdit): MappedEdit | undefined;
}

function unchangedSpans(
  base: string,
  working: string,
): readonly UnchangedSpan[] | undefined {
  if (base === working) return [{ start: 0, end: base.length, working: 0 }];
  const components = diffChars(base, working, {
    timeout: LIMITS.fixes.characterDiffMs,
  });
  if (components === undefined) return undefined;
  const spans: UnchangedSpan[] = [];
  let start = 0;
  let workingStart = 0;
  for (const { added, removed, value } of components) {
    const end = start + value.length;
    if (!added && !removed) spans.push({ start, end, working: workingStart });
    if (!added) start = end;
    if (!removed) workingStart += value.length;
  }
  return spans;
}

/** The last span that starts at or before a position. */
function spanAt(
  spans: readonly UnchangedSpan[],
  position: number,
): UnchangedSpan | undefined {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (spans[middle]!.start <= position) low = middle + 1;
    else high = middle;
  }
  return spans[low - 1];
}

/**
 * Finds a fix that an earlier run already wrote: the text on both sides of it
 * is unchanged, and the working text between them is its replacement. New lines
 * may have been added directly before or after it.
 */
function appliedPlace(
  spans: readonly UnchangedSpan[],
  { base, working }: { readonly base: string; readonly working: string },
  { start, end, replacement }: ExactFixEdit,
): MappedEdit | undefined {
  const workingPosition = (position: number) => {
    const span = spanAt(spans, position);
    return span === undefined || position >= span.end
      ? undefined
      : position - span.start + span.working;
  };
  const before = start === 0 ? -1 : workingPosition(start - 1);
  const after = end === base.length ? working.length : workingPosition(end);
  if (before === undefined || after === undefined) return undefined;
  const first = before + 1;
  const between = working.slice(first, after);
  const { length } = replacement;
  if (
    between === replacement ||
    (length > 0 && between.startsWith(`${replacement}\n`))
  )
    return { start: first, end: first + length, isApplied: true };
  if (length > 0 && between.endsWith(`\n${replacement}`))
    return { start: after - length, end: after, isApplied: true };
  return undefined;
}

/**
 * Moves edits from the base text to the working text with one diff per file.
 * An edit moves only when the text it replaces is unchanged or already holds its
 * replacement. An insertion also needs unchanged text on both sides, or its
 * place would be a guess.
 */
export function createExactEditMapping(
  base: string,
  working: string,
): ExactEditMapping | undefined {
  const spans = unchangedSpans(base, working);
  if (spans === undefined) return undefined;
  const unchangedPlace = ({ start, end }: ExactFixEdit) => {
    const span = spanAt(spans, start);
    if (span === undefined || end > span.end) return undefined;
    const offset = span.working - span.start;
    if (start === end) {
      const followsText = start > span.start || (start === 0 && offset === 0);
      const precedesText =
        end < span.end ||
        (end === base.length && end + offset === working.length);
      if (!followsText || !precedesText) return undefined;
    }
    return { start: start + offset, end: end + offset, isApplied: false };
  };
  return {
    mapEdit: (edit) =>
      unchangedPlace(edit) ?? appliedPlace(spans, { base, working }, edit),
  };
}

/** Applies the edits to the working text, or nothing when any cannot apply. */
export function composeExactFixes(
  base: string,
  working: string,
  edits: readonly ExactFixEdit[],
): string | undefined {
  const mapping = createExactEditMapping(base, working);
  if (mapping === undefined) return undefined;
  const pieces: string[] = [];
  let cursor = 0;
  for (const edit of [...edits].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  )) {
    const place = mapping.mapEdit(edit);
    if (place === undefined || place.start < cursor) return undefined;
    pieces.push(working.slice(cursor, place.start), edit.replacement);
    cursor = place.end;
  }
  pieces.push(working.slice(cursor));
  return pieces.join("");
}
