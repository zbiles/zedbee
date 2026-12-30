import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import type { Observation } from "../../../../core/findings/types.js";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import type { SourceMoveMap } from "../../../../core/findings/attribution/source-moves.js";
import { pairLocationObservations } from "../../../../core/findings/attribution/pair-locations.js";
import {
  pairSourceMoveLocations,
  pairSourceMoveMetrics,
} from "./pair-source-moves.js";
import { readContainedFile } from "../../../../core/project/read-contained-file.js";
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

/** Matches observations known only by position through the lines around them. */
export async function pairByLocation(
  set: SnapshotSet,
  sources: ObservationSources,
  changeSet: CheckRunContext["changeSet"],
): Promise<SnapshotSet> {
  const before = set.baseline.filter(isLocationOnly);
  const after = set.target.filter(isLocationOnly);
  const paired = pairLocationObservations(
    {
      observations: before,
      files: await readLocationSources(before, sources.baselineRegistry),
    },
    {
      observations: after,
      files: await readLocationSources(after, sources.targetRegistry),
    },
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

/** Matches observations whose surrounding code moved to another place. */
export async function pairBySourceMove(
  set: SnapshotSet,
  moves: SourceMoveMap,
  sources: ObservationSources,
  { checkId, signal }: { checkId: string; signal: AbortSignal },
): Promise<SnapshotSet> {
  if (checkDefinition(checkId)?.movableRules === undefined)
    return {
      ...set,
      baseline: pairSourceMoveMetrics(set.baseline, set.target, moves),
    };
  const paired = pairSourceMoveLocations(set.baseline, set.target, moves, {
    baseline: await readMovedSources(
      moves.pairs.map((pair) => pair.baseline.entity.file),
      sources.baselinePaths,
      sources.baselineRegistry,
      signal,
    ),
    target: await readMovedSources(
      moves.pairs.map((pair) => pair.target.entity.file),
      sources.targetPaths,
      sources.targetRegistry,
      signal,
    ),
  });
  return {
    ...set,
    baseline: paired.baselineObservations,
    target: paired.targetObservations,
  };
}
