import { dirname, resolve } from "node:path";
import type * as ts from "typescript";
import { isContainedPath } from "../../../shared/repository-path.js";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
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
  { dependencies, repositoryRoot }: WorkspaceLinkLookup,
  specifier: string,
  installedFile: string,
): WorkspaceLink | undefined {
  const name = packageName(specifier);
  if (name === undefined) return undefined;
  let directory = dirname(installedFile);
  while (isContainedPath(repositoryRoot, directory)) {
    const candidate = resolve(directory, "node_modules", name);
    if (dependencies.directoryExists(candidate)) {
      const folder = dependencies.repositoryFolder(candidate);
      return folder === undefined ? undefined : { name, folder };
    }
    if (directory === dirname(directory)) break;
    directory = dirname(directory);
  }
  return undefined;
}

/**
 * The snapshot's files as seen when `node_modules` links the package to a folder
 * of the repository; undefined when it does not. The folder in the working copy
 * is never read, because it can hold unstaged edits.
 */
export function workspaceLinkHost(
  lookup: WorkspaceLinkLookup,
  specifier: string,
  installedFile: string,
): ts.ModuleResolutionHost | undefined {
  const found = findWorkspaceLink(lookup, specifier, installedFile);
  if (found === undefined) return undefined;
  const { snapshotHost: host, snapshotRoot } = lookup;
  const link = resolve(snapshotRoot, "node_modules", found.name);
  const target = resolve(snapshotRoot, found.folder);
  const follow = (path: string) => {
    const absolute = resolve(path);
    return isContainedPath(link, absolute)
      ? target + absolute.slice(link.length)
      : absolute;
  };
  return {
    ...host,
    fileExists: (path) => host.fileExists(follow(path)),
    readFile: (path) => host.readFile(follow(path)),
    directoryExists: (path) =>
      isContainedPath(resolve(path), link) ||
      (host.directoryExists?.(follow(path)) ?? false),
    realpath: (path) => follow(path),
  };
}
