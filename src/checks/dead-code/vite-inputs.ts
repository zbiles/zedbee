import { relativeRepositoryPath } from "../../shared/repository-path.js";
import type { SnapshotRegistry } from "../../core/project/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../core/project/types.js";
import { compareCodeUnits } from "../../shared/compare.js";

/** Vite configuration names, in the order Vite looks for them. */
export const VITE_CONFIGS = ["js", "mjs", "ts", "cjs", "mts", "cts"].map(
  (ext) => `vite.config.${ext}`,
);

export const workspacePrefix = (workspace: WorkspaceInspection) =>
  workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;

export const declaresVite = (workspace: WorkspaceInspection): boolean =>
  workspace.dependencyDeclarations.some(({ name }) => name === "vite");

function viteInputPaths(
  workspace: WorkspaceInspection,
  explicit: readonly string[] = [],
): readonly string[] {
  return [
    ...(declaresVite(workspace)
      ? ["index.html", ...VITE_CONFIGS].map(
          (path) => `${workspacePrefix(workspace)}${path}`,
        )
      : []),
    ...explicit,
  ];
}

const inputClosures = new WeakMap<
  RepositoryInspection,
  Map<string, Promise<readonly string[]>>
>();

/** Targeted metadata only, retaining every contained symlink hop and absence. */
export function viteInputPathsForInspection(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  explicit: readonly string[] = [],
): Promise<readonly string[]> {
  let cache = inputClosures.get(inspection);
  if (cache === undefined) {
    cache = new Map();
    inputClosures.set(inspection, cache);
  }
  const key = JSON.stringify([workspace.relativeRoot, explicit]);
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = (async () => {
      const paths = new Set(viteInputPaths(workspace, explicit));
      if (paths.size === 0) return [];
      try {
        const registry = await captureSnapshotRegistry(
          inspection.snapshotRoot,
          [...paths],
        );
        for (const entry of registry.entries()) {
          if (entry.targetKind === "file" || entry.kind === "symlink")
            paths.add(entry.repositoryPath);
          if (entry.targetKind === "file")
            paths.add(canonicalRepositoryPath(registry, entry.canonicalPath));
        }
      } catch {
        /* Selected analyzer owns unsafe or unavailable input diagnostics. */
      }
      return [...paths].sort(compareCodeUnits);
    })();
    cache.set(key, pending);
  }
  return pending;
}

export function canonicalRepositoryPath(
  registry: SnapshotRegistry,
  canonicalPath: string,
): string {
  return relativeRepositoryPath(registry.snapshotRoot, canonicalPath);
}
