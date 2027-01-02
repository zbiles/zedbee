import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  intersectRanges,
  mergeLineRanges,
  type LineRange,
} from "../../../core/git/change-set.js";
import {
  formattingChanges,
  insertionRange,
  splitLines,
  type FormattingInsertion,
} from "../data/format-diff.js";
import { sourceForFile } from "../data/formatting-source.js";

export interface FormattedVersion {
  readonly file: string;
  readonly source: string;
  readonly formatted: string;
  /** Formats another version of this file with the same settings. */
  readonly format: (source: string) => Promise<string | undefined>;
}

interface FormattingProblems {
  readonly onStagedLines: readonly LineRange[];
  /** On lines the change did not add, such as next to a deletion. */
  readonly elsewhere: readonly LineRange[];
}

interface PreviousVersion {
  readonly source: string;
  readonly formatted: string;
}

/** The file before this change, or undefined when there is none to compare. */
async function previousVersion(
  context: CheckRunContext,
  { file, format }: FormattedVersion,
): Promise<PreviousVersion | undefined> {
  const change = context.changeSet.files.get(file);
  if (change === undefined || change.status === "added") return undefined;
  try {
    const source = await sourceForFile(
      context.snapshots.baselineDir,
      change.previousPath ?? file,
    );
    const formatted = source === undefined ? undefined : await format(source);
    return source === undefined || formatted === undefined
      ? undefined
      : { source, formatted };
  } catch (error) {
    if (context.signal.aborted) throw error;
    // An old version that cannot be formatted says nothing about this change.
    return undefined;
  }
}

/** Names an insertion by its text and the line on one side of it. */
function insertionKey(
  lines: readonly string[],
  { after, text }: FormattingInsertion,
  side: "above" | "below",
): string {
  const neighbour = lines[side === "above" ? after - 1 : after];
  return JSON.stringify([side, neighbour ?? null, text]);
}

/** Recognizes missing lines that were already missing before this change. */
async function oldInsertions(
  context: CheckRunContext,
  previous: PreviousVersion | undefined,
): Promise<ReadonlySet<string>> {
  if (previous === undefined) return new Set();
  const { source, formatted } = previous;
  const lines = splitLines(source);
  const { insertions } = await formattingChanges(source, formatted, {
    signal: context.signal,
  });
  return new Set(
    insertions.flatMap((insertion) => [
      insertionKey(lines, insertion, "above"),
      insertionKey(lines, insertion, "below"),
    ]),
  );
}

/** The insertions next to a staged line that were not already needed. */
async function stagedInsertions(
  context: CheckRunContext,
  { file, source }: FormattedVersion,
  insertions: readonly FormattingInsertion[],
  previous: PreviousVersion | undefined,
): Promise<readonly FormattingInsertion[]> {
  const isStaged = (line: number) =>
    context.changeSet.containsAddedLine(file, line);
  const touched = insertions.filter(
    ({ after }) => isStaged(after) || isStaged(after + 1),
  );
  if (touched.length === 0) return touched;
  const lines = splitLines(source);
  const old = await oldInsertions(context, previous);
  return touched.filter((insertion) => {
    const { after } = insertion;
    if (isStaged(after) && isStaged(after + 1)) return true;
    const unchangedSide = isStaged(after) ? "below" : "above";
    return !old.has(insertionKey(lines, insertion, unchangedSide));
  });
}

/**
 * Finds the formatting problems this change causes. When the file was formatted
 * before, that is all of them, even next to a deleted line. Otherwise it is the
 * ones on staged lines.
 */
export async function formattingProblems(
  context: CheckRunContext,
  input: FormattedVersion,
): Promise<FormattingProblems> {
  const { file, source, formatted } = input;
  if (source === formatted) return { onStagedLines: [], elsewhere: [] };
  const { rewritten, insertions } = await formattingChanges(source, formatted, {
    signal: context.signal,
  });
  const staged = context.changeSet.files.get(file)?.addedRanges ?? [];
  const sourceLines = Math.max(1, splitLines(source).length);
  const reportedOn = (insertion: FormattingInsertion) =>
    insertionRange(insertion, sourceLines);
  const previous = await previousVersion(context, input);
  const onStagedLines = mergeLineRanges([
    ...intersectRanges(rewritten, staged),
    ...(await stagedInsertions(context, input, insertions, previous)).map(
      reportedOn,
    ),
  ]);
  if (previous === undefined || previous.source !== previous.formatted)
    return { onStagedLines, elsewhere: [] };
  const elsewhere = [...rewritten, ...insertions.map(reportedOn)].filter(
    (range) => intersectRanges([range], onStagedLines).length === 0,
  );
  return { onStagedLines, elsewhere: mergeLineRanges(elsewhere) };
}
