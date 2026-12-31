import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import type { SourceMoveMap } from "../../../../core/findings/attribution/source-moves.js";
import type { SnapshotSet } from "./observation-set.js";
import { workspaceOwns } from "../../../../core/checks/results/source-moves.js";
import type { Observation } from "../../../../core/findings/types.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "../../../../core/files/ignored-directories.js";
import { captureSnapshotRegistry } from "../../../../core/files/capture-snapshot-registry.js";
import { owningWorkspace } from "../../../../core/project/workspace-owner.js";
import { canonicalizeSnapshotRoot } from "../../../../core/files/snapshot-root.js";

function observationPaths(input: readonly Observation[]): readonly string[] {
  return [
    ...new Set(
      input.flatMap((observation) =>
        [observation.location?.file, observation.entity?.file].filter(
          (path): path is string => path !== undefined,
        ),
      ),
    ),
  ].sort(compareCodeUnits);
}

interface PathScope {
  readonly side: "baseline" | "target";
  readonly target: CheckTarget;
  readonly inspection: RepositoryInspection;
  readonly registry: SnapshotRegistry;
  readonly renamedBaselinePaths?: ReadonlySet<string>;
}

function validateObservationPaths(
  input: readonly Observation[],
  { side, target, inspection, registry, renamedBaselinePaths }: PathScope,
): void {
  const validated = new Set<string>();
  for (const observation of input) {
    const paths = [observation.location?.file, observation.entity?.file].filter(
      (path): path is string => path !== undefined,
    );
    for (const path of paths) {
      if (validated.has(path)) continue;
      if (registry.resolve(path)?.targetKind !== "file") {
        throw new TypeError(`Unknown ${side} observation path`);
      }
      if (target.kind === "repository") continue;
      const owner = owningWorkspace(inspection.workspaces, path);
      if (
        owner?.relativeRoot !== target.relativeRoot &&
        !renamedBaselinePaths?.has(path)
      ) {
        throw new TypeError(
          `Observation path does not belong to its ${side} target`,
        );
      }
      validated.add(path);
    }
  }
}

async function snapshotRegistry(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  paths: readonly string[],
  readsIgnoredDirectories: boolean,
): Promise<SnapshotRegistry> {
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  if (inspection.snapshotRoot !== canonicalRoot) {
    throw new TypeError("Inspection does not match its repository snapshot");
  }
  const registry = await captureSnapshotRegistry(canonicalRoot, paths);
  // Requested inventories must retain the full inventory's excluded-path
  // boundary, including a symlink's canonical target and its ancestors.
  if (
    !readsIgnoredDirectories &&
    registry
      .entries()
      .some((entry) => hasIgnoredDirectorySegment(entry.repositoryPath))
  )
    throw new TypeError("Unknown observation path");
  return registry;
}

/** Repository paths each side's observations name, with their checked registry. */
export interface ObservationSources {
  readonly baselinePaths: readonly string[];
  readonly targetPaths: readonly string[];
  readonly baselineRegistry: SnapshotRegistry | undefined;
  readonly targetRegistry: SnapshotRegistry | undefined;
}

/** Baseline files another workspace owned before they moved into this target. */
function movedBaselinePaths(
  context: CheckRunContext,
  moves: SourceMoveMap | undefined,
): ReadonlySet<string> {
  const paths = new Set(
    moves?.pairs
      .filter((pair) =>
        workspaceOwns(context, "target", pair.target.entity.file),
      )
      .map((pair) => pair.baseline.entity.file),
  );
  for (const file of context.changeSet.files.values()) {
    if (
      file.status === "renamed" &&
      file.previousPath !== undefined &&
      owningWorkspace(context.targetInspection.workspaces, file.path)
        ?.relativeRoot === context.target.relativeRoot
    )
      paths.add(file.previousPath);
  }
  return paths;
}

/** Captures and validates every snapshot path the observations refer to. */
export async function captureObservationSources(
  checkId: string,
  context: CheckRunContext,
  set: SnapshotSet,
  moves: SourceMoveMap | undefined,
): Promise<ObservationSources> {
  const { baselineInspection, targetInspection, snapshots, target } = context;
  const readsIgnoredDirectories =
    checkDefinition(checkId)?.readsIgnoredDirectories === true;
  const baselinePaths = observationPaths(set.baseline);
  const targetPaths = observationPaths(set.target);
  const [baselineRegistry, targetRegistry] = await Promise.all([
    baselinePaths.length > 0
      ? snapshotRegistry(
          snapshots.baselineDir,
          baselineInspection,
          baselinePaths,
          readsIgnoredDirectories,
        )
      : undefined,
    targetPaths.length > 0
      ? snapshotRegistry(
          snapshots.targetDir,
          targetInspection,
          targetPaths,
          readsIgnoredDirectories,
        )
      : undefined,
  ]);
  if (baselineRegistry !== undefined)
    validateObservationPaths(set.baseline, {
      side: "baseline",
      target,
      inspection: baselineInspection,
      registry: baselineRegistry,
      renamedBaselinePaths: movedBaselinePaths(context, moves),
    });
  if (targetRegistry !== undefined)
    validateObservationPaths(set.target, {
      side: "target",
      target,
      inspection: targetInspection,
      registry: targetRegistry,
    });
  return { baselinePaths, targetPaths, baselineRegistry, targetRegistry };
}
