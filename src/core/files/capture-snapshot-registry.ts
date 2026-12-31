import { resolve } from "node:path";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import {
  type CaptureState,
  captureEntry,
  captureRequestedPath,
} from "./registry-entry-capture.js";
import {
  IGNORED_DIRECTORY_SET,
  TOOL_DIRECTORY_SET,
} from "./ignored-directories.js";
import { checkSymlink } from "./registry-symlinks.js";
import type {
  SnapshotRegistry,
  SnapshotRegistryEntry,
} from "./snapshot-registry.js";

function resolveRegistryEntry(
  state: CaptureState,
  repositoryPath: string,
): SnapshotRegistryEntry | undefined {
  const normalized = normalizeRepositoryPath(repositoryPath).replace(
    /^\.\//,
    "",
  );
  const exact = state.exactEntries.get(normalized);
  if (exact !== undefined) return exact;
  const components = normalized.split("/");
  for (let index = 1; index <= components.length; index += 1) {
    const failure = state.unavailableSymlinks.get(
      components.slice(0, index).join("/"),
    );
    if (failure !== undefined) throw failure;
  }
  for (let index = components.length - 1; index > 0; index -= 1) {
    const prefix = components.slice(0, index).join("/");
    const link = state.exactEntries.get(prefix);
    if (link?.kind !== "symlink" || link.targetKind !== "directory") continue;
    const suffix = components.slice(index).join("/");
    const target = state.absoluteEntries.get(
      resolve(link.canonicalPath, suffix),
    );
    if (target === undefined) return undefined;
    return Object.freeze({
      ...target,
      repositoryPath: normalized,
      absolutePath: resolve(state.snapshotRoot, normalized),
    });
  }
  return undefined;
}

export async function captureSnapshotRegistry(
  snapshotRoot: string,
  requestedPaths?: readonly string[],
  skippedDirectories: ReadonlySet<string> = IGNORED_DIRECTORY_SET,
): Promise<SnapshotRegistry> {
  const state: CaptureState = {
    snapshotRoot,
    requestedPaths,
    skippedDirectories,
    exactEntries: new Map(),
    absoluteEntries: new Map(),
    capturedEntries: [],
    unavailableSymlinks: new Map(),
    unavailableEntries: new Set(),
  };
  await captureEntry(state, ".");
  for (const path of requestedPaths ?? [])
    await captureRequestedPath(state, path);
  // captureLinkHops can append entries; this loop must visit them too.
  for (const entry of state.capturedEntries) {
    if (entry.kind === "symlink") await checkSymlink(state, entry);
  }
  const frozenEntries = Object.freeze(
    state.capturedEntries.filter(
      (entry) => !state.unavailableEntries.has(entry.repositoryPath),
    ),
  );

  return Object.freeze({
    snapshotRoot,
    unavailableSymlinks: state.unavailableSymlinks,
    exact: (repositoryPath: string) =>
      state.exactEntries.get(normalizeRepositoryPath(repositoryPath)),
    resolve: (repositoryPath: string) =>
      resolveRegistryEntry(state, repositoryPath),
    entries: () => frozenEntries,
  });
}

/**
 * Everything the project's code can import. That includes committed files in
 * folders like dist and generated, whose own code is not checked.
 */
export function captureImportableRegistry(
  snapshotRoot: string,
): Promise<SnapshotRegistry> {
  return captureSnapshotRegistry(snapshotRoot, undefined, TOOL_DIRECTORY_SET);
}
