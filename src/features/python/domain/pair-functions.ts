import type { ChangeSet } from "../../../core/git/change-set.js";
import {
  countLines,
  pairByLines,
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
  const pairs = new Map<MeasuredFunction, MeasuredFunction>();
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
  const byCode = pairByLines(unpaired, unsettled, (next, old) =>
    // Code that moved to another file is only the same when all of it is.
    old.path === next.earlierPath ? "most" : "all",
  );
  return new Map([...pairs, ...byCode]);
}
