import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { diffLines, type Change } from "diff";
import {
  mergeLineRanges,
  type LineRange,
} from "../../../core/git/change-set.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

const comparisonTimeoutMs = 2_000;
const diffModule = createRequire(import.meta.url).resolve("diff");

// Fixed code only. File contents are passed as data, never evaluated as code.
// Resolving the dependency here works in both source tests and the npm package.
const comparisonWorker = `
  const { parentPort, workerData } = require("node:worker_threads");
  const { diffLines } = require(workerData.diffModule);
  parentPort.postMessage(diffLines(workerData.source, workerData.formatted, {
    timeout: workerData.timeoutMs,
  }));
`;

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

function compareInWorker(
  source: string,
  formatted: string,
  deadline: number,
  signal?: AbortSignal,
): Promise<Change[]> {
  checkBudget(deadline, signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(comparisonWorker, {
      eval: true,
      execArgv: [],
      workerData: {
        source,
        formatted,
        diffModule,
        timeoutMs: Math.max(1, deadline - Date.now()),
      },
    });
    let settled = false;
    const finish = (error: unknown, changes?: Change[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      // Wait for termination so cancelled or timed-out work cannot keep running.
      void worker.terminate().then(() => {
        if (error !== undefined) reject(error);
        else resolve(changes!);
      }, reject);
    };
    const abort = () =>
      finish(new DOMException("Formatting comparison aborted", "AbortError"));
    const timer = setTimeout(
      () => finish(timeoutError()),
      Math.max(0, deadline - Date.now()),
    );
    worker.once("message", (changes: Change[] | undefined) => {
      if (changes === undefined || Date.now() >= deadline)
        finish(timeoutError());
      else finish(undefined, changes);
    });
    worker.once("error", (error) => finish(error));
    worker.once("exit", () =>
      finish(
        new Error(
          "Formatting comparison worker exited before returning a result",
        ),
      ),
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

function lineCount(value: string, reportedCount: number | undefined): number {
  if (reportedCount !== undefined) {
    return reportedCount;
  }
  if (value === "") {
    return 0;
  }
  const breaks = value.match(/\n/g)?.length ?? 0;
  return breaks + (value.endsWith("\n") ? 0 : 1);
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
  changes: readonly Change[],
  offset: number,
): FormattingChanges {
  const rewritten: LineRange[] = [];
  const insertions: FormattingInsertion[] = [];
  let sourceLine = offset + 1;
  let previousWasRemoval = false;

  for (const change of changes) {
    const count = lineCount(change.value, change.count);
    if (change.added === true) {
      if (!previousWasRemoval)
        insertions.push({ after: sourceLine - 1, text: change.value });
      previousWasRemoval = false;
      continue;
    }
    previousWasRemoval = change.removed === true;
    if (previousWasRemoval && count > 0)
      rewritten.push({ start: sourceLine, end: sourceLine + count - 1 });
    sourceLine += count;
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

/** Every source line the formatter would change. */
export async function formattingTransformationRanges(
  source: string,
  formatted: string,
  options: ComparisonOptions = {},
): Promise<LineRange[]> {
  const changes = await formattingChanges(source, formatted, options);
  const sourceLines = Math.max(1, splitLines(source).length);
  return mergeLineRanges([
    ...changes.rewritten,
    ...changes.insertions.map((insertion) =>
      insertionRange(insertion, sourceLines),
    ),
  ]);
}

export async function formattingChanges(
  source: string,
  formatted: string,
  options: ComparisonOptions = {},
): Promise<FormattingChanges> {
  const timeoutMs = options.timeoutMs ?? comparisonTimeoutMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0)
    throw new TypeError("Invalid formatting comparison time limit");
  const deadline = Date.now() + timeoutMs;
  checkBudget(deadline, options.signal);
  if (source === formatted) return { rewritten: [], insertions: [] };

  const { offset, before, after } = changedMiddle(source, formatted);
  checkBudget(deadline, options.signal);
  const kept = new Set(before);
  // Nothing in between survives, so there is nothing to tell apart.
  if (before.length > 0 && !after.some((line) => kept.has(line)))
    return {
      rewritten: [{ start: offset + 1, end: offset + before.length }],
      insertions: [],
    };

  const oldText = before.join("");
  const newText = after.join("");
  // Small edits finish without starting a worker. Bound both time and edit
  // distance here so large ambiguous rewrites cannot monopolize the main thread.
  const immediate = diffLines(oldText, newText, {
    maxEditLength: 32,
    timeout: Math.min(10, Math.max(1, deadline - Date.now())),
  });
  checkBudget(deadline, options.signal);
  const changes =
    immediate ??
    (await compareInWorker(oldText, newText, deadline, options.signal));
  return changesInSource(changes, offset);
}
