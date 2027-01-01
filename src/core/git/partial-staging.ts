import { TEMPORARY_FOLDERS } from "../../shared/temporary-folders.js";
import { isMissingPathError } from "../../shared/path-errors.js";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LIMITS } from "../../shared/settings/limits.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { batchesWithinBytes } from "./byte-batches.js";
import type { ChangeSet } from "./change-set.js";
import type { GitClient } from "./client.js";

async function sourceIndexPath(
  git: GitClient,
  options: { readonly signal?: AbortSignal },
): Promise<string> {
  const selected = git.selectedComparison?.indexPath;
  if (selected !== undefined) return selected;
  const index = await git.run(["rev-parse", "--git-path", "index"], options);
  return resolve(git.repositoryRoot, index.stdout);
}

/** Paths whose working-tree content differs from the index bound to `git`. */
async function pathsDifferingFromIndex(
  git: GitClient,
  paths: Iterable<string>,
  options: { readonly signal?: AbortSignal },
): Promise<Set<string>> {
  const changed = new Set<string>();
  for (const batch of batchesWithinBytes(
    paths,
    (path) => Buffer.byteLength(path) + 1,
    LIMITS.git.argumentBytes,
  )) {
    const output = await git.run(
      [
        "--no-optional-locks",
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--name-only",
        "-z",
        "--",
        ...batch,
      ],
      options,
    );
    for (const path of output.stdout.split("\0")) if (path) changed.add(path);
  }
  return changed;
}

async function existsInWorkingTree(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

/** Compare selected paths without retaining working-tree file contents. */
export async function readPartlyStagedPaths(
  git: GitClient,
  changes: ChangeSet,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const options = signal === undefined ? {} : { signal };
  const selection = git.selectedComparison;
  const sourceIndex = await sourceIndexPath(git, options);
  const temporary = await mkdtemp(
    join(tmpdir(), TEMPORARY_FOLDERS.workingTreeDiff),
  );
  let changed: Set<string>;
  try {
    const copiedIndex = join(temporary, "index");
    await copyFile(sourceIndex, copiedIndex);
    const comparison = git.withSelectedIndex(
      copiedIndex,
      selection?.baselineCommit ?? null,
      selection?.diffBase ?? "HEAD",
    );
    changed = await pathsDifferingFromIndex(
      comparison,
      changes.files.keys(),
      options,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  for (const file of changes.files.values()) {
    signal?.throwIfAborted();
    if (file.status !== "deleted") continue;
    if (await existsInWorkingTree(join(git.repositoryRoot, file.path)))
      changed.add(file.path);
  }
  return [...changes.files.keys()]
    .filter((path) => changed.has(path))
    .sort(compareCodeUnits);
}
