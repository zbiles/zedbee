import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type * as ts from "typescript";
import { isContainedPath } from "../../../shared/repository-path.js";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { LinkedFolders } from "./linked-folders.js";
import { packageName } from "../project/package-name.js";

/** A package that `node_modules` links to a folder of the repository itself. */
interface WorkspaceLink {
  readonly name: string;
  /** The linked folder, relative to the repository. */
  readonly folder: string;
}

/** Where to look for a package, and for the snapshot's copy of it. */
interface WorkspaceLinkLookup {
  readonly dependencies: CapturedDependencies;
  readonly linkedFolders: LinkedFolders;
  readonly repositoryRoot: string;
  readonly snapshotRoot: string;
  /** Sees only the captured snapshot. */
  readonly snapshotHost: ts.ModuleResolutionHost;
}

/**
 * Finds the package as Node does, from the nearest `node_modules` up. Undefined
 * means it is really installed, or not there at all.
 */
function findWorkspaceLink(
  { dependencies, linkedFolders, repositoryRoot }: WorkspaceLinkLookup,
  specifier: string,
  installedFile: string,
): WorkspaceLink | undefined {
  const name = packageName(specifier);
  if (name === undefined) return undefined;
  let directory = dirname(installedFile);
  while (isContainedPath(repositoryRoot, directory)) {
    const candidate = linkedFolders.realPath(
      resolve(directory, "node_modules", name),
    );
    if (dependencies.directoryExists(candidate)) {
      const folder = dependencies.repositoryFolder(candidate);
      return folder === undefined ? undefined : { name, folder };
    }
    if (directory === dirname(directory)) break;
    directory = dirname(directory);
  }
  return undefined;
}

/** A linked package, resolved against two versions of its folder. */
export interface LinkedPackageHosts {
  /** Reads the snapshot's copy. */
  readonly snapshot: ts.ModuleResolutionHost;
  /**
   * Finds files of the working copy, without reading any. Undefined when the
   * snapshot does not have the package, as before a workspace was moved.
   */
  readonly workingCopy: ts.ModuleResolutionHost | undefined;
}

/**
 * Undefined unless `node_modules` links the package to a folder of the
 * repository. Contents come only from the snapshot, because the working copy can
 * hold unstaged edits.
 */
export function linkedPackageHosts(
  lookup: WorkspaceLinkLookup,
  specifier: string,
  installedFile: string,
): LinkedPackageHosts | undefined {
  const found = findWorkspaceLink(lookup, specifier, installedFile);
  if (found === undefined) return undefined;
  const { snapshotHost: host, snapshotRoot, repositoryRoot } = lookup;
  const link = resolve(snapshotRoot, "node_modules", found.name);
  const target = resolve(snapshotRoot, found.folder);
  const follow = (path: string, folder = target) => {
    const absolute = resolve(path);
    return isContainedPath(link, absolute)
      ? folder + absolute.slice(link.length)
      : absolute;
  };
  const snapshot: ts.ModuleResolutionHost = {
    ...host,
    fileExists: (path) => host.fileExists(follow(path)),
    readFile: (path) => host.readFile(follow(path)),
    directoryExists: (path) =>
      isContainedPath(resolve(path), link) ||
      (host.directoryExists?.(follow(path)) ?? false),
    realpath: (path) => follow(path),
  };
  if (!host.fileExists(resolve(target, "package.json")))
    return { snapshot, workingCopy: undefined };
  const live = resolve(repositoryRoot, found.folder);
  return {
    snapshot,
    workingCopy: {
      fileExists: (path) =>
        isContainedPath(link, resolve(path)) &&
        (statSync(follow(path, live), { throwIfNoEntry: false })?.isFile() ??
          false),
      readFile: (path) => snapshot.readFile(path),
      realpath: (path) => follow(path),
    },
  };
}
