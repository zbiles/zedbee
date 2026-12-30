import { LIMITS } from "../settings/limits.js";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GitClient } from "./client.js";
import type { ChangeSet } from "./change-set.js";
import { compareCodeUnits } from "../shared/compare.js";

/** Compare selected paths without retaining working-tree file contents. */
export async function readPartlyStagedPaths(
  git: GitClient,
  changes: ChangeSet,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const changed = new Set<string>();
  const selection = git.selectedComparison;
  const sourceIndex =
    selection?.indexPath ??
    resolve(
      git.repositoryRoot,
      (
        await git.run(
          ["rev-parse", "--git-path", "index"],
          signal === undefined ? {} : { signal },
        )
      ).stdout,
    );
  const temporary = await mkdtemp(join(tmpdir(), "zedbee-worktree-diff-"));
  try {
    const copiedIndex = join(temporary, "index");
    await copyFile(sourceIndex, copiedIndex);
    const comparison = git.withSelectedIndex(
      copiedIndex,
      selection?.baselineCommit ?? null,
      selection?.diffBase ?? "HEAD",
    );
    let batch: string[] = [];
    let bytes = 0;
    const flush = async () => {
      if (batch.length === 0) return;
      const output = await comparison.run(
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
        signal === undefined ? {} : { signal },
      );
      for (const path of output.stdout.split("\0")) if (path) changed.add(path);
      batch = [];
      bytes = 0;
    };
    for (const file of changes.files.values()) {
      const size = Buffer.byteLength(file.path) + 1;
      if (bytes + size > LIMITS.git.argumentBytes) await flush();
      batch.push(file.path);
      bytes += size;
    }
    await flush();
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  for (const file of changes.files.values()) {
    signal?.throwIfAborted();
    if (file.status !== "deleted") continue;
    try {
      await lstat(join(git.repositoryRoot, file.path));
      changed.add(file.path);
    } catch (error) {
      if (
        !["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
    }
  }
  return [...changes.files.keys()]
    .filter((path) => changed.has(path))
    .sort(compareCodeUnits);
}
