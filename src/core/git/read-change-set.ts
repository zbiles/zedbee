import type { ChangeSet } from "./change-set.js";
import type { GitClient } from "./client.js";
import {
  COMMIT_DIFF_OPTIONS,
  NAME_STATUS_DIFF_OPTIONS,
  STAGED_DIFF_OPTIONS,
  commitDiffRunOptions,
  stagedDiffCommand,
} from "./diff-options.js";
import { changeSetFromNameStatus } from "./name-status-parser.js";
import { changeSetFromPatch } from "./patch-parser.js";

export async function discoverStagedChangeSet(
  git: GitClient,
  signal?: AbortSignal,
): Promise<ChangeSet> {
  const metadata = await git.run(
    [
      ...stagedDiffCommand(git),
      ...NAME_STATUS_DIFF_OPTIONS,
      "--find-renames",
      "-l0",
    ],
    signal === undefined ? {} : { signal },
  );
  return changeSetFromNameStatus(metadata.stdout);
}

export async function discoverCommitChangeSet(
  git: GitClient,
  baselineCommit: string,
  targetCommit: string,
  signal?: AbortSignal,
): Promise<ChangeSet> {
  const metadata = await git.run(
    [
      "diff",
      ...NAME_STATUS_DIFF_OPTIONS,
      "--find-renames=50%",
      "-l0",
      "--end-of-options",
      baselineCommit,
      targetCommit,
    ],
    commitDiffRunOptions(targetCommit, signal),
  );
  return changeSetFromNameStatus(metadata.stdout);
}

export async function readStagedChangeSet(
  git: GitClient,
  signal?: AbortSignal,
): Promise<ChangeSet> {
  const patch = await git.run(
    [...stagedDiffCommand(git), ...STAGED_DIFF_OPTIONS],
    signal === undefined ? {} : { signal },
  );
  return changeSetFromPatch(patch.stdout);
}

export async function readCommitChangeSet(
  git: GitClient,
  baselineCommit: string,
  targetCommit: string,
  signal?: AbortSignal,
): Promise<ChangeSet> {
  const patch = await git.run(
    [
      "diff",
      ...COMMIT_DIFF_OPTIONS,
      "--end-of-options",
      baselineCommit,
      targetCommit,
    ],
    commitDiffRunOptions(targetCommit, signal),
  );
  return changeSetFromPatch(patch.stdout);
}
