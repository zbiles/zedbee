import { sha256Hex } from "../../../shared/sha256.js";
import { lineRuns, type LineRun } from "../../../shared/line-runs.js";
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
