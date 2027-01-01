import { sha256Hex } from "../../../shared/sha256.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { diffLines } from "diff";
import type { Observation, SourceLocation } from "../types.js";
import type { ChangeSet } from "../../git/change-set.js";
import { SOURCE_PLACEHOLDER } from "../diagnostic-redaction.js";
import { renamedPaths } from "./renamed-paths.js";

export interface SnapshotLocationObservations {
  readonly observations: readonly Observation[];
  readonly files: Readonly<Record<string, string>>;
}

function anchoredOpening(observation: Observation): boolean {
  return observation.rule === "jsx-a11y/no-noninteractive-element-interactions";
}

/** A sentence with names can change with every edit, such as a list of them. */
function fixedMessage({ message }: Observation): string | null {
  return message.includes(SOURCE_PLACEHOLDER) ? null : message;
}

function comparisonIdentity(
  observation: Observation,
  location = observation.location,
): string {
  return sha256Hex(
    JSON.stringify([
      observation.rule,
      location?.file,
      location?.startLine,
      location?.startColumn,
      anchoredOpening(observation) ? null : location?.endLine,
      anchoredOpening(observation) ? null : location?.endColumn,
      observation.comparisonIdentity ?? fixedMessage(observation),
    ]),
  );
}

/** A run of old lines and the new lines now in their place. */
interface LineRun {
  readonly baselineStart: number;
  readonly targetStart: number;
  baselineCount: number;
  targetCount: number;
  readonly unchanged: boolean;
}

function lineRuns(before: string, after: string): readonly LineRun[] {
  const components = diffLines(before, after, {
    timeout: LIMITS.results.lineDiffMs,
  });
  if (components === undefined)
    throw new Error("Diagnostic comparison timed out.");
  const runs: LineRun[] = [];
  let baselineStart = 1;
  let targetStart = 1;
  for (const { count = 0, added, removed } of components) {
    const unchanged = !added && !removed;
    let run = runs.at(-1);
    if (run === undefined || unchanged || run.unchanged) {
      run = {
        baselineStart,
        targetStart,
        baselineCount: 0,
        targetCount: 0,
        unchanged,
      };
      runs.push(run);
    }
    if (!added) {
      run.baselineCount += count;
      baselineStart += count;
    }
    if (!removed) {
      run.targetCount += count;
      targetStart += count;
    }
  }
  return runs;
}

/** Where an old line is now, or undefined when nothing took its place. */
function currentLine(
  runs: readonly LineRun[],
  line: number,
  mustBeUnchanged: boolean,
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

/** Pair existing diagnostics across unchanged source spans and Git file renames. */
export function pairLocationObservations(
  baseline: SnapshotLocationObservations,
  target: SnapshotLocationObservations,
  changeSet: ChangeSet,
): {
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
} {
  const renames = renamedPaths(changeSet.files);
  const runsByFile = new Map<string, readonly LineRun[]>();
  const runsFor = (
    file: string,
    before: string,
    after: string,
  ): readonly LineRun[] => {
    let runs = runsByFile.get(file);
    if (runs === undefined) {
      runs = lineRuns(before, after);
      runsByFile.set(file, runs);
    }
    return runs;
  };
  const targetLocation = (
    location: SourceLocation,
    anchor: boolean,
  ): SourceLocation | undefined => {
    const file = renames.get(location.file) ?? location.file;
    const samePosition = { ...location, file };
    const before = baseline.files[location.file];
    const after = target.files[file];
    if (before !== undefined && before === after) return samePosition;
    if (
      before === undefined ||
      after === undefined ||
      location.startLine === undefined
    )
      return anchor ? undefined : samePosition;
    const runs = runsFor(location.file, before, after);
    const startLine = currentLine(runs, location.startLine, anchor);
    if (startLine === undefined) return undefined;
    if (location.endLine === undefined || anchor)
      return { ...samePosition, startLine };
    const endLine = currentLine(runs, location.endLine, false);
    return endLine === undefined
      ? undefined
      : { ...samePosition, startLine, endLine };
  };
  return {
    baselineObservations: baseline.observations.map((observation) => {
      const location =
        observation.location === undefined
          ? undefined
          : targetLocation(observation.location, anchoredOpening(observation));
      return {
        ...observation,
        comparisonIdentity:
          observation.location !== undefined && location === undefined
            ? `unmapped-baseline:${comparisonIdentity(observation)}`
            : comparisonIdentity(observation, location),
      };
    }),
    targetObservations: target.observations.map((observation) => ({
      ...observation,
      comparisonIdentity: comparisonIdentity(observation),
    })),
  };
}
