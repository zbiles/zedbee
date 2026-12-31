import { readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  isContainedPath,
  normalizeRepositoryPath,
} from "../../shared/repository-path.js";
import { IGNORED_DIRECTORY_SET } from "./ignored-directories.js";
import { unsafePath } from "./unsafe-path.js";
import {
  type CaptureState,
  captureRequestedPath,
  invalidSnapshot,
} from "./registry-entry-capture.js";
import type { SnapshotRegistryEntry } from "./snapshot-registry.js";
import { RepositoryInspectionError } from "./inspection-error.js";

function repositoryPathOf(state: CaptureState, absolutePath: string): string {
  return normalizeRepositoryPath(relative(state.snapshotRoot, absolutePath));
}

/** Capture every hop of a requested symbolic link and its ancestors. */
async function captureLinkHops(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): Promise<void> {
  // realpath collapses intermediate links. Retain each immediate hop and its
  // ancestors so retargeting any participating link is an input change.
  // Entries are deduplicated; realpath above rejects cycles before traversal.
  let destination: string;
  try {
    const parent = await realpath(dirname(entry.absolutePath));
    if (!isContainedPath(state.snapshotRoot, parent)) throw unsafePath();
    const linkPath = join(parent, basename(entry.absolutePath));
    destination = resolve(parent, await readlink(linkPath));
    if (linkPath !== entry.absolutePath)
      await captureRequestedPath(state, repositoryPathOf(state, linkPath));
  } catch {
    throw invalidSnapshot();
  }
  if (!isContainedPath(state.snapshotRoot, destination)) throw unsafePath();
  if (destination !== state.snapshotRoot)
    await captureRequestedPath(state, repositoryPathOf(state, destination));
  if (entry.canonicalPath !== state.snapshotRoot)
    await captureRequestedPath(
      state,
      repositoryPathOf(state, entry.canonicalPath),
    );
}

function pointsIntoIgnoredDirectory(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): boolean {
  return relative(state.snapshotRoot, entry.canonicalPath)
    .split(sep)
    .some((part) => IGNORED_DIRECTORY_SET.has(part));
}

function excludeSymlink(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): void {
  state.unavailableSymlinks.set(
    entry.repositoryPath,
    new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      "Zedbee could not inventory a symbolic link into an excluded directory.",
      {
        path: entry.repositoryPath,
        reason: "excluded-symlink",
        targetKind: entry.targetKind,
      },
    ),
  );
  state.unavailableEntries.add(entry.repositoryPath);
  state.exactEntries.delete(entry.repositoryPath);
  state.absoluteEntries.delete(entry.absolutePath);
}

function isRegisteredTarget(
  registered: SnapshotRegistryEntry | undefined,
  entry: SnapshotRegistryEntry,
): boolean {
  return (
    registered !== undefined &&
    registered.kind !== "symlink" &&
    registered.targetIdentity.device === entry.targetIdentity.device &&
    registered.targetIdentity.inode === entry.targetIdentity.inode
  );
}

export async function checkSymlink(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): Promise<void> {
  if (state.requestedPaths !== undefined) await captureLinkHops(state, entry);
  const registeredTarget = state.absoluteEntries.get(entry.canonicalPath);
  if (
    registeredTarget === undefined &&
    state.requestedPaths === undefined &&
    pointsIntoIgnoredDirectory(state, entry)
  ) {
    excludeSymlink(state, entry);
    return;
  }
  if (!isRegisteredTarget(registeredTarget, entry)) throw invalidSnapshot();
}
