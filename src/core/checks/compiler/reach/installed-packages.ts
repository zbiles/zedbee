import { posix, resolve } from "node:path";
import { isRecord } from "#src/shared/is-record.js";
import { compareCodeUnits } from "#src/shared/compare.js";
import type { RepositoryInspection } from "#src/core/project/types.js";
import { CapturedDependencies } from "#src/core/checks/cache/captured-dependencies.js";
import type { DependencyInputManifest } from "#src/core/checks/contract/dependency-manifest.js";
import { CheckIncompleteError } from "#src/core/checks/failures/incomplete-error.js";
import type { InspectionContext } from "#src/core/checks/contract/adapter.js";

/** What the project's `node_modules` folders hold at their top level. */
export interface InstalledPackages {
  /** Installed packages by name, with the names of their dependencies. */
  readonly packages: ReadonlyMap<string, readonly string[]>;
  /** Repository folders that packages are linked to, by package name. */
  readonly links: ReadonlyMap<string, ReadonlySet<string>>;
}

interface Listing {
  readonly repositoryRoot: string;
  readonly manifest: DependencyInputManifest;
}

const listings = new WeakMap<RepositoryInspection, Listing[]>();

/** Every folder from which a workspace's imports look for `node_modules`. */
function lookupFolders({ workspaces }: RepositoryInspection): string[] {
  const folders = new Set(["."]);
  for (const { relativeRoot } of workspaces)
    for (
      let folder = relativeRoot;
      folder !== ".";
      folder = posix.dirname(folder)
    )
      folders.add(folder);
  return [...folders].sort(compareCodeUnits);
}

function dependencyNames(manifest: string | undefined): readonly string[] {
  if (manifest === undefined) return [];
  const value: unknown = JSON.parse(manifest);
  return isRecord(value)
    ? [value.dependencies, value.peerDependencies].flatMap((names) =>
        isRecord(names) ? Object.keys(names) : [],
      )
    : [];
}

/**
 * Lists installed packages, and remembers the list so that
 * `assertInstalledPackagesUnchanged` can compare it after the checks ran.
 */
export function listInstalledPackages({
  repositoryRoot,
  targetInspection,
}: InspectionContext): InstalledPackages {
  const dependencies = new CapturedDependencies({ repositoryRoot });
  const packages = new Map<string, readonly string[]>();
  const links = new Map<string, Set<string>>();
  const list = (folder: string, scope = "") => {
    for (const { name, type } of dependencies.directoryEntries(folder)) {
      const path = resolve(folder, name);
      if (type === "directory" && scope === "" && name.startsWith("@")) {
        list(path, `${name}/`);
        continue;
      }
      if (name.startsWith(".")) continue;
      const target =
        type === "symlink" ? dependencies.repositoryFolder(path) : undefined;
      if (target === undefined) {
        packages.set(scope + name, [
          ...(packages.get(scope + name) ?? []),
          ...dependencyNames(dependencies.readFile(`${path}/package.json`)),
        ]);
        continue;
      }
      const targets = links.get(scope + name) ?? new Set<string>();
      targets.add(target);
      links.set(scope + name, targets);
    }
  };
  for (const folder of lookupFolders(targetInspection))
    list(resolve(repositoryRoot, folder, "node_modules"));
  const manifest = dependencies.manifest();
  if (manifest === undefined)
    throw new Error("Installed packages could not be listed");
  const remembered = listings.get(targetInspection) ?? [];
  remembered.push({ repositoryRoot, manifest });
  listings.set(targetInspection, remembered);
  return { packages, links };
}

/** Call after the checks, before trusting that a skipped one was not needed. */
export function assertInstalledPackagesUnchanged({
  targetInspection,
}: InspectionContext): void {
  for (const { repositoryRoot, manifest } of listings.get(targetInspection) ??
    [])
    if (!CapturedDependencies.validate(manifest, { repositoryRoot }))
      throw new CheckIncompleteError({
        code: "COMPARISON_INPUTS_CHANGED",
        message:
          "Inputs used to select compiler checks changed during this scan.",
        remediation:
          "Wait for dependency installation or file updates to finish, then rerun the scan.",
      });
}

export function forgetInstalledPackages(context: InspectionContext): void {
  listings.delete(context.targetInspection);
}
