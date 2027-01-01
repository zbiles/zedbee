import { lineRuns, type LineRun } from "../../../shared/line-runs.js";

/** A word or a single mark, such as `value` or `(`. */
interface Token {
  readonly text: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

interface Position {
  readonly startLine: number;
  readonly startColumn: number;
}

const TOKEN = /[\p{L}\p{N}_$]+|[^\s]/gu;

function readTokens(
  lines: readonly string[],
  first: number,
  count: number,
): readonly Token[] {
  return lines.slice(first - 1, first - 1 + count).flatMap((text, index) =>
    [...text.matchAll(TOKEN)].map((match) => ({
      text: match[0],
      line: first + index,
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
}

/** Where an old line is now, or undefined when nothing took its place. */
export function currentLine(
  runs: readonly LineRun[],
  line: number,
  mustBeUnchanged = false,
): number | undefined {
  const run = runs.find(
    ({ baselineStart, baselineCount }) =>
      baselineStart <= line && line < baselineStart + baselineCount,
  );
  if (run === undefined || (mustBeUnchanged && !run.unchanged))
    return undefined;
  const offset = line - run.baselineStart;
  return offset < run.targetCount ? run.targetStart + offset : undefined;
}

/**
 * Joins edits that only blank lines or lone brackets separate. Those look the
 * same everywhere, so they do not show which old code became which new code.
 */
function editedRuns(
  runs: readonly LineRun[],
  before: readonly string[],
): readonly LineRun[] {
  const joined: LineRun[] = [];
  for (const [index, run] of runs.entries()) {
    const last = joined.at(-1);
    const isEdited =
      !run.unchanged ||
      (last?.unchanged === false &&
        index < runs.length - 1 &&
        !/[\p{L}\p{N}]/u.test(
          before
            .slice(
              run.baselineStart - 1,
              run.baselineStart - 1 + run.baselineCount,
            )
            .join(""),
        ));
    if (isEdited && last?.unchanged === false)
      joined[joined.length - 1] = {
        ...last,
        baselineCount: last.baselineCount + run.baselineCount,
        targetCount: last.targetCount + run.targetCount,
      };
    else joined.push({ ...run, unchanged: !isEdited });
  }
  return joined;
}

/**
 * Follows a place in the old code to the new code. Within edited lines it goes
 * by words rather than columns, so indenting, wrapping or renaming does not
 * lose the place.
 */
export function followCode(
  before: string,
  after: string,
  runs: readonly LineRun[],
): (place: Position) => Position | undefined {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const edits = editedRuns(runs, oldLines);
  const readEdit = (edit: LineRun) => {
    const old = readTokens(oldLines, edit.baselineStart, edit.baselineCount);
    const current = readTokens(newLines, edit.targetStart, edit.targetCount);
    const asLines = (tokens: readonly Token[]) =>
      tokens.map(({ text }) => `${text}\n`).join("");
    return { old, current, runs: lineRuns(asLines(old), asLines(current)) };
  };
  const read = new Map<LineRun, ReturnType<typeof readEdit>>();

  return (place) => {
    const edit = edits.find(
      ({ baselineStart, baselineCount }) =>
        baselineStart <= place.startLine &&
        place.startLine < baselineStart + baselineCount,
    );
    if (edit === undefined) return undefined;
    if (edit.unchanged) {
      const startLine = currentLine(runs, place.startLine);
      return startLine === undefined ? undefined : { ...place, startLine };
    }
    const tokens = read.get(edit) ?? readEdit(edit);
    read.set(edit, tokens);
    const column = place.startColumn - 1;
    const index = tokens.old.findIndex(
      ({ line, end }) => line === place.startLine && column < end,
    );
    if (index < 0) return undefined;
    const position = currentLine(tokens.runs, index + 1);
    const token =
      position === undefined ? undefined : tokens.current[position - 1];
    return token === undefined
      ? undefined
      : {
          startLine: token.line,
          startColumn:
            token.start + Math.max(0, column - tokens.old[index]!.start) + 1,
        };
  };
}
