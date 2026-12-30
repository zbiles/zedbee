import type { GitClient } from "../client.js";
import {
  SelectedIndexCleanupError,
  captureSelectedIndexComparison,
} from "../comparison/selected.js";
import { resolveIndexBaseline } from "../comparison/index-baseline.js";
import type { CommitRange } from "../diff-options.js";
import {
  SnapshotConstructionCleanupError,
  safeConstructionError,
} from "./construction-error.js";
import { verifyDirectory } from "./contained-path.js";
import {
  type SnapshotEntry,
  assertResolvedIndex,
  readCommitEntries,
  readIndexEntries,
  symlinkPathsOf,
} from "./entries.js";
import { materializeEntries } from "./materialize.js";
import {
  type OwnedSnapshotRoot,
  cleanupConstructionFailure,
  createOwnedSnapshotRoot,
} from "./owned-root.js";
import type { SnapshotPair } from "./pair.js";
import { settleSnapshotWork } from "./work.js";

interface PairContents {
  readonly baselineEntries: readonly SnapshotEntry[];
  readonly targetEntries: readonly SnapshotEntry[];
  readonly baselineRef: string | null;
  readonly targetRef: string;
}

/** Write both sides at once; a failure on either side removes the whole root. */
async function materializePair(
  git: GitClient,
  root: OwnedSnapshotRoot,
  contents: PairContents,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  const { baselineEntries, targetEntries, baselineRef, targetRef } = contents;
  try {
    const [baselineUnsupportedEntries, unsupportedEntries] =
      await settleSnapshotWork(
        (ownedSignal) =>
          materializeEntries(
            git,
            baselineEntries,
            root.baselineDir,
            ownedSignal,
          ),
        (ownedSignal) =>
          materializeEntries(git, targetEntries, root.targetDir, ownedSignal),
        signal === undefined ? {} : { signal },
      );
    return {
      baselineDir: root.baselineDir,
      targetDir: root.targetDir,
      baselineRef,
      targetRef,
      baselineUnsupportedEntries,
      unsupportedEntries,
      baselineSymlinkPaths: symlinkPathsOf(baselineEntries),
      symlinkPaths: symlinkPathsOf(targetEntries),
      cleanup: root.cleanup,
    };
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}

export async function buildCommitSnapshotPairOptimized(
  repositoryRoot: string,
  git: GitClient,
  { baselineCommit, targetCommit }: CommitRange,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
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
  return materializePair(
    git,
    await createOwnedSnapshotRoot(),
    {
      baselineEntries,
      targetEntries,
      baselineRef: baselineCommit,
      targetRef: targetCommit,
    },
    signal,
  );
}

export const buildCommitSnapshotPair = buildCommitSnapshotPairOptimized;

/** Build a fresh baseline alongside an already materialized, merge-owned target. */
export async function buildMergeBaselineSnapshot(
  repositoryRoot: string,
  git: GitClient,
  comparison: { readonly baselineRef: string; readonly target: SnapshotPair },
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  const { baselineRef, target } = comparison;
  const entries = await readCommitEntries(
    repositoryRoot,
    git,
    baselineRef,
    signal,
  );
  const root = await createOwnedSnapshotRoot();
  try {
    await verifyDirectory(target.targetDir);
    const baselineUnsupportedEntries = await materializeEntries(
      git,
      entries,
      root.baselineDir,
      signal,
    );
    return {
      ...target,
      baselineDir: root.baselineDir,
      baselineRef,
      baselineUnsupportedEntries,
      baselineSymlinkPaths: symlinkPathsOf(entries),
      cleanup: root.cleanup,
    };
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}

export async function buildSnapshotPairOptimized(
  repositoryRoot: string,
  git: GitClient,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  await assertResolvedIndex(git, signal);
  const root = await createOwnedSnapshotRoot();
  try {
    const baselineCommit =
      git.selectedComparison === undefined
        ? await resolveIndexBaseline(git, signal)
        : git.selectedComparison.baselineCommit;
    const targetEntries = await readIndexEntries(repositoryRoot, git, signal);
    const baselineEntries =
      baselineCommit === null
        ? []
        : await readCommitEntries(repositoryRoot, git, baselineCommit, signal);
    return materializePair(
      git,
      root,
      {
        baselineEntries,
        targetEntries,
        baselineRef: baselineCommit === null ? null : "HEAD",
        targetRef: "index",
      },
      signal,
    );
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}

/** Standalone callers get the same fixed selection as a complete scan. */
export async function buildSnapshotPair(
  repositoryRoot: string,
  git: GitClient,
  signal?: AbortSignal,
): Promise<SnapshotPair> {
  if (git.selectedComparison !== undefined)
    return buildSnapshotPairOptimized(repositoryRoot, git, signal);
  const selected = await captureSelectedIndexComparison(git, signal);
  let pair: SnapshotPair | undefined;
  let failed = false;
  let primaryError: unknown;
  try {
    pair = await buildSnapshotPairOptimized(
      repositoryRoot,
      selected.bind(git),
      signal,
    );
  } catch (error) {
    failed = true;
    primaryError = error;
  }
  let selectionCleanupFailed = false;
  try {
    await selected.cleanup();
  } catch (error) {
    selectionCleanupFailed = true;
    if (!failed) primaryError = error;
  }
  if (!failed && !selectionCleanupFailed) return pair!;
  // Snapshot and selected-index cleanup are independent. A failure in either
  // must not skip the other or replace the original construction failure.
  try {
    await pair?.cleanup();
  } catch {
    throw new SnapshotConstructionCleanupError(
      safeConstructionError(primaryError),
    );
  }
  if (selectionCleanupFailed) throw new SelectedIndexCleanupError(primaryError);
  throw primaryError;
}
