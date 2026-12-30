import type { GitClient } from "../../src/core/git/client.js";
import { resolveIndexBaseline } from "../../src/core/git/comparison/index-baseline.js";
import type { CommitRange } from "../../src/core/git/diff-options.js";
import {
  assertResolvedIndex,
  readCommitEntries,
  readIndexEntries,
  symlinkPathsOf,
} from "../../src/core/git/snapshot/entries.js";
import { materializeEntries } from "../../src/core/git/snapshot/materialize.js";
import {
  cleanupConstructionFailure,
  createOwnedSnapshotRoot,
} from "../../src/core/git/snapshot/owned-root.js";
import type {
  SnapshotPair,
  UnsupportedIndexEntry,
} from "../../src/core/git/snapshot/pair.js";

/**
 * One-step-at-a-time builders. Tests compare the concurrent builders against
 * them; production scans use `build.ts`.
 */
export async function buildCommitSnapshotPairSerial(
  repositoryRoot: string,
  git: GitClient,
  { baselineCommit, targetCommit }: CommitRange,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  const root = await createOwnedSnapshotRoot();
  try {
    const baselineEntries = await readCommitEntries(
      repositoryRoot,
      git,
      baselineCommit,
      signal,
    );
    const targetEntries = await readCommitEntries(
      repositoryRoot,
      git,
      targetCommit,
      signal,
    );
    const baselineSymlinkPaths = symlinkPathsOf(baselineEntries);
    const symlinkPaths = symlinkPathsOf(targetEntries);
    const baselineUnsupportedEntries = await materializeEntries(
      git,
      baselineEntries,
      root.baselineDir,
      signal,
    );
    const unsupportedEntries = await materializeEntries(
      git,
      targetEntries,
      root.targetDir,
      signal,
    );
    return {
      baselineDir: root.baselineDir,
      targetDir: root.targetDir,
      baselineRef: baselineCommit,
      targetRef: targetCommit,
      baselineUnsupportedEntries,
      baselineSymlinkPaths,
      symlinkPaths,
      unsupportedEntries,
      cleanup: root.cleanup,
    };
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}

export async function buildSnapshotPairSerial(
  repositoryRoot: string,
  git: GitClient,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  await assertResolvedIndex(git, signal);
  const root = await createOwnedSnapshotRoot();
  try {
    const selectedEntries = await readIndexEntries(repositoryRoot, git, signal);
    const symlinkPaths = symlinkPathsOf(selectedEntries);
    const unsupportedEntries = await materializeEntries(
      git,
      selectedEntries,
      root.targetDir,
      signal,
    );

    const baselineCommit =
      git.selectedComparison === undefined
        ? await resolveIndexBaseline(git, signal)
        : git.selectedComparison.baselineCommit;
    const baselineRef = baselineCommit === null ? null : "HEAD";
    let baselineUnsupportedEntries: readonly UnsupportedIndexEntry[] = [];
    let baselineSymlinkPaths: readonly string[] = [];
    if (baselineRef === "HEAD") {
      const baselineEntries = await readCommitEntries(
        repositoryRoot,
        git,
        baselineCommit!,
        signal,
      );
      baselineUnsupportedEntries = await materializeEntries(
        git,
        baselineEntries,
        root.baselineDir,
        signal,
      );
      baselineSymlinkPaths = symlinkPathsOf(baselineEntries);
    }
    return {
      baselineDir: root.baselineDir,
      targetDir: root.targetDir,
      baselineRef,
      targetRef: "index",
      baselineUnsupportedEntries,
      baselineSymlinkPaths,
      symlinkPaths,
      unsupportedEntries,
      cleanup: root.cleanup,
    };
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}
