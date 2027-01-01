import type { ChangeSet } from "../../../core/git/change-set.js";
import {
  countLines,
  similarity,
  type LineCounts,
} from "../../../shared/line-similarity.js";
import type { PythonSide } from "./analysis-side.js";
import type { PythonCheck, PythonDiagnostic } from "./snapshot-contract.js";

type MetricDiagnostic = PythonDiagnostic &
  Required<Pick<PythonDiagnostic, "metric" | "entity">>;

export interface MeasuredFunction {
  readonly path: string;
  /** Where the file was before the change, which is usually `path`. */
  readonly earlierPath: string;
  readonly diagnostic: MetricDiagnostic;
  readonly lines: () => LineCounts;
}

/** Every function that one check measured in a snapshot, in source order. */
export function measuredFunctions(
  { result, files }: PythonSide,
  check: PythonCheck,
  changes?: ChangeSet,
): MeasuredFunction[] {
  return result.files.flatMap(({ path, diagnostics }) => {
    let source: readonly string[] | undefined;
    const earlierPath = changes?.files.get(path)?.previousPath ?? path;
    return diagnostics
      .filter(
        (d): d is MetricDiagnostic =>
          d.check === check && d.metric !== undefined && d.entity !== undefined,
      )
      .map((diagnostic) => ({
        path,
        earlierPath,
        diagnostic,
        lines: () => {
          source ??= (files[path] ?? "").split(/\r\n?|\n/u);
          const { startLine, endLine } = diagnostic.entity;
          return countLines(source.slice(startLine - 1, endLine));
        },
      }));
  });
}

/** The functions of each name, whose number only tells them apart. */
function groupByName(
  functions: readonly MeasuredFunction[],
): Map<string, MeasuredFunction[]> {
  const groups = new Map<string, MeasuredFunction[]>();
  for (const measured of functions) {
    const { earlierPath, diagnostic } = measured;
    const key = `${earlierPath}\0${diagnostic.entity.identity.replace(/#\d+$/u, "")}`;
    const group = groups.get(key);
    if (group) group.push(measured);
    else groups.set(key, [measured]);
  }
  return groups;
}

type Pairs = Map<MeasuredFunction, MeasuredFunction>;

/**
 * The function with the most lines in common, unless two are as close. Length
 * tells a function from one nested in it, which shares most of its lines.
 */
function closest(
  next: MeasuredFunction,
  candidates: readonly MeasuredFunction[],
): MeasuredFunction | undefined {
  const lines = next.lines();
  const [first, second] = candidates
    .map((old) => {
      const before = old.lines();
      return {
        old,
        score: similarity(before, lines),
        lengthGap: Math.abs(before.total - lines.total),
      };
    })
    .filter(({ old, score }) =>
      // Code that moved to another file is only the same when all of it is.
      old.path === next.earlierPath ? score > 0.5 : score === 1,
    )
    .sort(
      (left, right) =>
        right.score - left.score || left.lengthGap - right.lengthGap,
    );
  return first?.score === second?.score &&
    first?.lengthGap === second?.lengthGap
    ? undefined
    : first?.old;
}

/** Pairs functions whose name cannot tell, by the lines they are made of. */
function pairByCode(
  nexts: readonly MeasuredFunction[],
  olds: readonly MeasuredFunction[],
): Pairs {
  const found = nexts.map((next) => [next, closest(next, olds)] as const);
  const pairs: Pairs = new Map();
  for (const [next, old] of found)
    if (
      old !== undefined &&
      found.filter(([, other]) => other === old).length === 1
    )
      pairs.set(next, old);
  return pairs;
}

/**
 * Finds the earlier self of each function over the limit. A name decides it
 * while as many functions have that name as before. Otherwise the code does:
 * most of its lines within a file, and all of them in another file.
 */
export function pairWithEarlier(
  earlier: readonly MeasuredFunction[],
  current: readonly MeasuredFunction[],
  isOverLimit: (measured: MeasuredFunction) => boolean,
): ReadonlyMap<MeasuredFunction, MeasuredFunction> {
  const byName = groupByName(current);
  const pairs: Pairs = new Map();
  const unsettled: MeasuredFunction[] = [];
  for (const [name, olds] of groupByName(earlier)) {
    const nexts = byName.get(name);
    if (nexts?.length === olds.length)
      for (const [at, old] of olds.entries()) pairs.set(nexts[at]!, old);
    else unsettled.push(...olds);
  }
  const unpaired = current.filter(
    (next) => !pairs.has(next) && isOverLimit(next),
  );
  return new Map([...pairs, ...pairByCode(unpaired, unsettled)]);
}
