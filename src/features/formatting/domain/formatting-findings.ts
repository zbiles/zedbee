import { defined } from "../../../shared/defined.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { incompleteResult } from "../../../core/checks/results/incomplete-result.js";
import { managedAutomaticFixFor } from "../../../core/findings/attribution/fingerprint.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import {
  intersectRanges,
  mergeLineRanges,
  type LineRange,
} from "../../../core/git/change-set.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { formattingFingerprint } from "./fingerprint.js";
import {
  formattingChanges,
  insertionRange,
  splitLines,
  type FormattingInsertion,
} from "../data/format-diff.js";
import { sourceForFile } from "../data/formatting-source.js";

export function finding(
  file: string,
  startLine: number,
  endLine: number,
  engine: "managed" | "project",
): Finding {
  return {
    id: formattingFingerprint(file, startLine, endLine),
    check: "formatting",
    rule: "prettier",
    severity: "error",
    message:
      engine === "managed"
        ? "This code does not match Zedbee's managed Prettier format."
        : "This code does not match this project's Prettier format.",
    location: { file, startLine, endLine },
    remediation:
      "Run zedbee fix formatting, review the working-file changes, and stage the desired result.",
    automaticFix: managedAutomaticFixFor("formatting")!,
    attribution: {
      kind: "transformation-diff",
      staged: true,
      evidence: [
        `Prettier transformation overlaps staged target lines ${startLine}-${endLine}`,
      ],
    },
  };
}

/** A problem on lines the change did not add, such as next to a deletion. */
function findingElsewhere(
  file: string,
  { start, end }: LineRange,
  engine: "managed" | "project",
): Finding {
  const found = finding(file, start, end, engine);
  return {
    ...found,
    attribution: {
      ...found.attribution,
      evidence: ["The file matched the Prettier format before this change"],
    },
  };
}

interface FormattedFile {
  readonly file: string;
  readonly source: string;
  readonly formatted: string;
  readonly engine: "managed" | "project";
  /** Formats another version of this file with the same settings. */
  readonly format: (source: string) => Promise<string | undefined>;
}

interface PreviousVersion {
  readonly source: string;
  readonly formatted: string;
}

/** The file before this change, or undefined when there is none to compare. */
async function previousVersion(
  context: CheckRunContext,
  { file, format }: FormattedFile,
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
  { file, source }: FormattedFile,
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
 * Reports the formatting problems this change causes. When the file was
 * formatted before, that is all of them, even next to a deleted line. Otherwise
 * it is the ones on staged lines.
 */
export async function attributeFormatting(
  context: CheckRunContext,
  input: FormattedFile,
): Promise<Finding[]> {
  try {
    return await findingsFor(context, input);
  } catch (error) {
    if (!(error instanceof CheckIncompleteError)) throw error;
    throw new CheckIncompleteError({
      code: error.code,
      message: `The formatting comparison for ${input.file} exceeded its time limit.`,
      path: input.file,
      remediation: error.remediation,
    });
  }
}

export function comparisonIncomplete(error: CheckIncompleteError): CheckResult {
  return incompleteResult({
    checkId: "formatting",
    durationMs: 0,
    code: error.code,
    message: error.message,
    ...defined({ path: error.path }),
    remediation: error.remediation,
  });
}

async function findingsFor(
  context: CheckRunContext,
  input: FormattedFile,
): Promise<Finding[]> {
  const { file, source, formatted, engine } = input;
  if (source === formatted) return [];
  const { rewritten, insertions } = await formattingChanges(source, formatted, {
    signal: context.signal,
  });
  const staged = context.changeSet.files.get(file)?.addedRanges ?? [];
  const sourceLines = Math.max(1, splitLines(source).length);
  const reportedOn = (insertion: FormattingInsertion) =>
    insertionRange(insertion, sourceLines);
  const previous = await previousVersion(context, input);
  const wasFormatted =
    previous !== undefined && previous.source === previous.formatted;
  const touched = mergeLineRanges([
    ...intersectRanges(rewritten, staged),
    ...(await stagedInsertions(context, input, insertions, previous)).map(
      reportedOn,
    ),
  ]);
  const elsewhere = wasFormatted
    ? [...rewritten, ...insertions.map(reportedOn)].filter(
        (range) => intersectRanges([range], touched).length === 0,
      )
    : [];
  return [
    ...touched.map(({ start, end }) => finding(file, start, end, engine)),
    ...mergeLineRanges(elsewhere).map((range) =>
      findingElsewhere(file, range, engine),
    ),
  ].sort((a, b) => a.location!.startLine! - b.location!.startLine!);
}
