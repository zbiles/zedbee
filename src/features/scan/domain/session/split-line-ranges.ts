import pLimit from "p-limit";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import { addWholeFileLineRanges } from "../../../../core/git/line-ranges.js";
import { countSnapshotFileLines } from "../../../../core/git/snapshot/count-lines.js";
import type { SnapshotPair } from "../../../../core/git/snapshot/pair.js";
import { joinSnapshotReaders } from "../../../../core/git/snapshot/work.js";
import type { BaseComparison, SessionRun } from "./session-run.js";
import type { PreparedSource } from "./types.js";

interface RangeSelection {
  /** Paths Git must not diff as text. */
  readonly excludedPaths: ReadonlySet<string>;
  /** Text files whose baseline was not text, so every line is new. */
  readonly wholeFilePaths: readonly string[];
}

function selectRanges(
  changeSet: ChangeSet,
  snapshots: SnapshotPair,
): RangeSelection {
  const excludedPaths = new Set(
    snapshots.unsupportedEntries.map((entry) => entry.path),
  );
  for (const path of snapshots.symlinkPaths ?? []) excludedPaths.add(path);
  const baselineUnsupportedPaths = new Set(
    (snapshots.baselineUnsupportedEntries ?? []).map((entry) => entry.path),
  );
  for (const path of snapshots.baselineSymlinkPaths ?? [])
    baselineUnsupportedPaths.add(path);
  const wholeFilePaths = [...changeSet.files.values()]
    .filter(
      (file) =>
        file.status !== "deleted" &&
        !excludedPaths.has(file.path) &&
        baselineUnsupportedPaths.has(file.previousPath ?? file.path),
    )
    .map((file) => file.path);
  for (const path of wholeFilePaths) excludedPaths.add(path);
  return { excludedPaths, wholeFilePaths };
}

async function countLines(
  snapshotRoot: string,
  paths: readonly string[],
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<string, number>> {
  const limit = pLimit(8);
  const counts = await joinSnapshotReaders(
    paths.map((path) =>
      limit(() => countSnapshotFileLines(snapshotRoot, path, signal)),
    ),
  );
  const lineCounts = new Map<string, number>();
  for (const [index, path] of paths.entries()) {
    const count = counts[index];
    if (count !== undefined) lineCounts.set(path, count);
  }
  return lineCounts;
}

/** Complete a change set that was discovered without its added lines. */
export async function addSplitLineRanges(
  run: SessionRun,
  { git, changeSet }: PreparedSource,
  snapshots: SnapshotPair,
  baseComparison: BaseComparison | undefined,
): Promise<ChangeSet> {
  const { options, dependencies } = run;
  run.enterPhase("change-discovery");
  const { excludedPaths, wholeFilePaths } = selectRanges(changeSet, snapshots);
  const rangeOptions =
    options.signal === undefined ? {} : { signal: options.signal };
  const ranged =
    baseComparison === undefined
      ? await dependencies.addIndexLineRanges!(
          git,
          changeSet,
          excludedPaths,
          rangeOptions,
        )
      : await dependencies.addCommitLineRanges!(git, changeSet, excludedPaths, {
          baselineCommit: baseComparison.baselineCommit,
          targetCommit: baseComparison.targetCommit,
          ...rangeOptions,
        });
  if (wholeFilePaths.length === 0) return ranged;
  return addWholeFileLineRanges(
    ranged,
    await countLines(snapshots.targetDir, wholeFilePaths, options.signal),
  );
}
