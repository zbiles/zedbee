import { lstat, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { GitClient } from "../git/client.js";
import { LIMITS } from "../settings/limits.js";
import { compareCodeUnits } from "../shared/compare.js";
import {
  isContainedPath,
  normalizeRepositoryPath,
} from "../shared/repository-path.js";
import { captureSnapshotRegistry } from "./capture-snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "./ignored-directories.js";
import { unsafePath } from "./paths.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";

function missingPath(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR"].includes(
    (error as NodeJS.ErrnoException).code ?? "",
  );
}

async function hasGitMarker(directory: string): Promise<boolean> {
  try {
    await lstat(join(directory, ".git"));
    return true;
  } catch (error) {
    if (missingPath(error)) return false;
    throw error;
  }
}

/** Whether a directory is a nested checkout; undefined when it is a link. */
async function checkoutBoundary(
  directory: string,
): Promise<boolean | undefined> {
  try {
    const metadata = await lstat(directory);
    // A link is not a nested repository boundary. Validate its real
    // target below, including rejecting links outside the repository.
    if (metadata.isSymbolicLink()) return undefined;
    return metadata.isDirectory() && (await hasGitMarker(directory));
  } catch (error) {
    if (!missingPath(error)) throw error;
    return false;
  }
}

async function insideNestedCheckout(
  canonicalRoot: string,
  path: string,
  boundaryCache: Map<string, boolean>,
): Promise<boolean> {
  const components = path.split("/");
  // Include the final component: Git lists submodule/gitlink directories too.
  for (let index = 1; index <= components.length; index += 1) {
    const prefix = components.slice(0, index).join("/");
    let boundary = boundaryCache.get(prefix);
    if (boundary === undefined) {
      boundary = await checkoutBoundary(join(canonicalRoot, prefix));
      if (boundary === undefined) return false;
      boundaryCache.set(prefix, boundary);
    }
    if (boundary) return true;
  }
  return false;
}

/** The path to keep for one resolved target, or undefined to skip it. */
function keptPath(
  canonicalRoot: string,
  selectedPaths: ReadonlySet<string>,
  result: PromiseSettledResult<{ path: string; target: string }>,
): string | undefined {
  if (result.status === "rejected") {
    // Deleted index entries should not become live project candidates.
    if (missingPath(result.reason)) return undefined;
    throw result.reason;
  }
  const { path, target } = result.value;
  if (!isContainedPath(canonicalRoot, target)) throw unsafePath();
  const targetPath =
    normalizeRepositoryPath(relative(canonicalRoot, target)) || ".";
  return selectedPaths.has(targetPath) ? path : undefined;
}

/**
 * Keep the paths whose real target is part of the selection. Targets resolve
 * in batches, but results are checked in path order, so the first failing
 * path still decides which error is thrown.
 */
async function containedSelection(
  canonicalRoot: string,
  paths: readonly string[],
  selectedPaths: ReadonlySet<string>,
): Promise<string[]> {
  const containedPaths: string[] = [];
  for (
    let start = 0;
    start < paths.length;
    start += LIMITS.concurrency.fileReads
  ) {
    const settled = await Promise.allSettled(
      paths
        .slice(start, start + LIMITS.concurrency.fileReads)
        .map(async (path) => ({
          path,
          target: await realpath(join(canonicalRoot, path)),
        })),
    );
    for (const result of settled) {
      const kept = keptPath(canonicalRoot, selectedPaths, result);
      if (kept !== undefined) containedPaths.push(kept);
    }
  }
  return containedPaths;
}

/** Inventory live repository files, excluding ignored files and nested checkouts. */
export async function captureWorkingTreeRegistry(
  repositoryRoot: string,
): Promise<SnapshotRegistry> {
  const canonicalRoot = await realpath(repositoryRoot);
  // Inspection fixtures and unpacked projects need no Git metadata. Keep the
  // immutable snapshot inventory's behavior for these callers.
  if (!(await hasGitMarker(canonicalRoot)))
    return captureSnapshotRegistry(canonicalRoot);

  const git = new GitClient(canonicalRoot);
  const { stdout } = await git.run([
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const paths: string[] = [];
  const boundaryCache = new Map<string, boolean>();
  for (const path of [...new Set(stdout.split("\0").filter(Boolean))].sort(
    compareCodeUnits,
  )) {
    if (
      !hasIgnoredDirectorySegment(path) &&
      !(await insideNestedCheckout(canonicalRoot, path, boundaryCache))
    )
      paths.push(path);
  }
  // The snapshot registry also inventories symlink targets. Only let it see
  // links whose real target is part of this working-tree selection, otherwise
  // an alias could reintroduce an ignored or nested checkout's manifest.
  const selectedPaths = new Set(["."]);
  for (const path of paths) {
    const components = path.split("/");
    for (let index = 1; index <= components.length; index += 1)
      selectedPaths.add(components.slice(0, index).join("/"));
  }
  return captureSnapshotRegistry(
    canonicalRoot,
    await containedSelection(canonicalRoot, paths, selectedPaths),
  );
}
