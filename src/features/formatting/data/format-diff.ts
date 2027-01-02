import { diffArrays } from "diff";
import {
  mergeLineRanges,
  type LineRange,
} from "../../../core/git/change-set.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

const comparisonTimeoutMs = 2_000;

interface ComparisonOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

function timeoutError(): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "FORMATTING_DIFF_TIMEOUT",
    message: "The formatting comparison exceeded its time limit.",
    remediation:
      "Format the affected file with Prettier directly or edit its formatting manually, then review and stage the changes and scan again.",
  });
}

function checkBudget(deadline: number, signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Formatting comparison aborted", "AbortError");
  }
  if (Date.now() >= deadline) throw timeoutError();
}

export const splitLines = (text: string): readonly string[] =>
  text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

interface ChangedMiddle {
  /** How many lines come before it. */
  readonly offset: number;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/**
 * Sets aside the lines both versions start and end with. A diff of the whole
 * text can match a repeated line, such as a blank one, with the wrong copy, and
 * then blame lines at the end that the formatter leaves alone.
 */
function changedMiddle(source: string, formatted: string): ChangedMiddle {
  const before = splitLines(source);
  const after = splitLines(formatted);
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let tail = 0;
  while (
    tail < shorter - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  return {
    offset: start,
    before: before.slice(start, before.length - tail),
    after: after.slice(start, after.length - tail),
  };
}

/**
 * What a line says, without what formatters usually change. Comparing these
 * keeps a restyled file from looking like a different one, which would take
 * too long to compare.
 */
const contentOf = (line: string): string =>
  line.replaceAll(/[\s;,]+/gu, "").replaceAll("'", '"');

/** A run of lines that both versions share, or that only one of them has. */
interface LineRun {
  readonly added?: boolean;
  readonly removed?: boolean;
  readonly count: number;
}

/** Lines the formatter adds without touching the lines around them. */
export interface FormattingInsertion {
  /** The source line above it: 0 at the start of the file. */
  readonly after: number;
  readonly text: string;
}

export interface FormattingChanges {
  /** Source lines the formatter rewrites or removes. */
  readonly rewritten: readonly LineRange[];
  readonly insertions: readonly FormattingInsertion[];
}

function changesInSource(
  runs: readonly LineRun[],
  { offset, before, after }: ChangedMiddle,
): FormattingChanges {
  const rewritten: LineRange[] = [];
  const insertions: FormattingInsertion[] = [];
  let source = 0;
  let target = 0;
  let previousWasRemoval = false;

  for (const { added, removed, count } of runs) {
    if (added === true) {
      if (!previousWasRemoval)
        insertions.push({
          after: offset + source,
          text: after.slice(target, target + count).join(""),
        });
      target += count;
    } else if (removed === true) {
      rewritten.push({
        start: offset + source + 1,
        end: offset + source + count,
      });
      source += count;
    } else {
      for (let end = source + count; source < end; source++, target++)
        if (before[source] !== after[target])
          rewritten.push({
            start: offset + source + 1,
            end: offset + source + 1,
          });
    }
    previousWasRemoval = removed === true;
  }

  return { rewritten: mergeLineRanges(rewritten), insertions };
}

/** The line an insertion is reported on: the one after it, or the last. */
export function insertionRange(
  { after }: FormattingInsertion,
  sourceLines: number,
): LineRange {
  const line = Math.min(after + 1, sourceLines);
  return { start: line, end: line };
}

export function formattingChanges(
  source: string,
  formatted: string,
  options: ComparisonOptions = {},
): FormattingChanges {
  const timeoutMs = options.timeoutMs ?? comparisonTimeoutMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0)
    throw new TypeError("Invalid formatting comparison time limit");
  const deadline = Date.now() + timeoutMs;
  checkBudget(deadline, options.signal);
  if (source === formatted) return { rewritten: [], insertions: [] };

  const middle = changedMiddle(source, formatted);
  const { offset, before, after } = middle;
  checkBudget(deadline, options.signal);
  const kept = new Set(before);
  // Nothing in between survives, so there is nothing to tell apart.
  if (before.length > 0 && !after.some((line) => kept.has(line)))
    return {
      rewritten: [{ start: offset + 1, end: offset + before.length }],
      insertions: [],
    };

  const oldLines = before.map(contentOf);
  const newLines = after.map(contentOf);
  // Undefined when the time runs out.
  const runs = diffArrays(oldLines, newLines, {
    timeout: Math.max(1, deadline - Date.now()),
  });
  if (runs === undefined) throw timeoutError();
  return changesInSource(runs, middle);
}
