import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import type { Observation } from "../../../../core/findings/types.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import type { SourceMoveMap } from "../../../../core/findings/attribution/source-moves.js";
import { pairLocationObservations } from "../../../../core/findings/attribution/pair-locations.js";
import {
  pairSourceMoveLocations,
  pairSourceMoveMetrics,
} from "./pair-source-moves.js";
import { readContainedFile } from "../../../../core/files/read-contained-file.js";
import type { ObservationSources } from "./observation-paths.js";
import type { SnapshotSet } from "./observation-set.js";

function isLocationOnly(observation: Observation): boolean {
  return (
    observation.location !== undefined &&
    observation.entity === undefined &&
    observation.metric === undefined &&
    observation.comparisonIdentity === undefined
  );
}

async function readLocationSources(
  observations: readonly Observation[],
  registry: SnapshotRegistry | undefined,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const observation of observations) {
    const file = observation.location!.file;
    if (files[file] === undefined) {
      if (registry === undefined)
        throw new Error("Merge diagnostic source was not validated.");
      files[file] = await readContainedFile(registry, file);
    }
  }
  return files;
}

async function pairLocations(
  { baseline, target }: Pick<SnapshotSet, "baseline" | "target">,
  sources: ObservationSources,
  changeSet: CheckRunContext["changeSet"],
) {
  return pairLocationObservations(
    {
      observations: baseline,
      files: await readLocationSources(baseline, sources.baselineRegistry),
    },
    {
      observations: target,
      files: await readLocationSources(target, sources.targetRegistry),
    },
    changeSet,
  );
}

/** Matches observations known only by position through the lines around them. */
export async function pairByLocation(
  set: SnapshotSet,
  sources: ObservationSources,
  changeSet: CheckRunContext["changeSet"],
): Promise<SnapshotSet> {
  const paired = await pairLocations(
    {
      baseline: set.baseline.filter(isLocationOnly),
      target: set.target.filter(isLocationOnly),
    },
    sources,
    changeSet,
  );
  return {
    ...set,
    baseline: [
      ...set.baseline.filter((observation) => !isLocationOnly(observation)),
      ...paired.baselineObservations,
    ],
    target: [
      ...set.target.filter((observation) => !isLocationOnly(observation)),
      ...paired.targetObservations,
    ],
  };
}

async function readMovedSources(
  moved: readonly string[],
  observed: readonly string[],
  registry: SnapshotRegistry | undefined,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const path of new Set(moved)) {
    if (!observed.includes(path)) continue;
    signal.throwIfAborted();
    if (registry !== undefined)
      result[path] = await readContainedFile(registry, path);
  }
  return result;
}

/** Gives old measurements the names their functions moved to. */
export function pairMovedMetrics(
  set: SnapshotSet,
  moves: SourceMoveMap,
): SnapshotSet {
  return {
    ...set,
    baseline: pairSourceMoveMetrics(set.baseline, set.target, moves),
  };
}

/** Matches problems of movable rules, which may be in code that moved. */
export async function pairMovableRules(
  set: SnapshotSet,
  moves: SourceMoveMap,
  sources: ObservationSources,
  context: Pick<CheckRunContext, "changeSet" | "signal">,
): Promise<SnapshotSet> {
  const isMovable = ({ check, rule }: Observation) =>
    checkDefinition(check)?.movableRules?.includes(rule) === true;
  const { moved, left } = pairSourceMoveLocations(
    {
      baseline: set.baseline.filter(isMovable),
      target: set.target.filter(isMovable),
    },
    moves,
    {
      baseline: await readMovedSources(
        moves.pairs.map((pair) => pair.baseline.entity.file),
        sources.baselinePaths,
        sources.baselineRegistry,
        context.signal,
      ),
      target: await readMovedSources(
        moves.pairs.map((pair) => pair.target.entity.file),
        sources.targetPaths,
        sources.targetRegistry,
        context.signal,
      ),
    },
  );
  const paired = await pairLocations(left, sources, context.changeSet);
  return {
    ...set,
    baseline: [
      ...set.baseline.filter((observation) => !isMovable(observation)),
      ...moved.baseline,
      ...paired.baselineObservations,
    ],
    target: [
      ...set.target.filter((observation) => !isMovable(observation)),
      ...moved.target,
      ...paired.targetObservations,
    ],
  };
}
