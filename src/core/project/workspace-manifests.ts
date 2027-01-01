import { LOCKFILE_MANAGERS } from "./package-manager.js";
import { posix } from "node:path";
import { compareCodeUnits } from "../../shared/compare.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import {
  type SnapshotRegistry,
  pathExists,
} from "../files/snapshot-registry.js";
import type { compileWorkspacePatterns } from "./workspace-patterns.js";

export function discoverSelectedWorkspaceManifests(
  registry: SnapshotRegistry,
  patterns: ReturnType<typeof compileWorkspacePatterns>,
): readonly string[] {
  if (patterns.length === 0) {
    return [];
  }
  const manifests = new Set<string>();
  for (const entry of registry.entries()) {
    if (
      entry.targetKind === "file" &&
      posix.basename(entry.repositoryPath) === "package.json"
    ) {
      const workspaceRoot = posix.dirname(entry.repositoryPath);
      if (workspaceRoot !== "." && patterns.matches(workspaceRoot)) {
        manifests.add(entry.repositoryPath);
      }
    }

    if (
      entry.kind === "symlink" &&
      entry.targetKind === "directory" &&
      patterns.matches(entry.repositoryPath)
    ) {
      const manifestPath = posix.join(entry.repositoryPath, "package.json");
      if (pathExists(registry, manifestPath)) {
        manifests.add(manifestPath);
      }
    }
  }
  return [...manifests];
}

export const ROOT_MANIFEST_PATH = "package.json";

export function allPackageManifests(
  registry: SnapshotRegistry,
): readonly string[] {
  return registry
    .entries()
    .filter(
      (entry) =>
        entry.targetKind === "file" &&
        posix.basename(entry.repositoryPath) === "package.json",
    )
    .map((entry) => entry.repositoryPath);
}

/** Projects with a lockfile of their own, which are installed by themselves. */
export function standaloneManifests(
  registry: SnapshotRegistry,
): readonly string[] {
  return allPackageManifests(registry).filter((manifest) =>
    Object.keys(LOCKFILE_MANAGERS).some((lockfile) =>
      pathExists(registry, posix.join(posix.dirname(manifest), lockfile)),
    ),
  );
}

/** Unique non-root manifests, shallowest first, then by code unit. */
export function nestedManifestOrder(
  paths: readonly string[],
): readonly string[] {
  return [...new Set(paths.map(normalizeRepositoryPath))]
    .filter((path) => path !== ROOT_MANIFEST_PATH)
    .sort(
      (left, right) =>
        left.split("/").length - right.split("/").length ||
        compareCodeUnits(left, right),
    );
}
