import { batchesWithinBytes } from "./byte-batches.js";
import {
  type ChangeSet,
  type ChangedFile,
  changeSetFromFiles,
  changeSetFromMap,
} from "./change-set.js";
import type { GitClient } from "./client.js";
import {
  COMMIT_DIFF_OPTIONS,
  type CommitRange,
  STAGED_DIFF_OPTIONS,
  commitDiffRunOptions,
  stagedDiffCommand,
} from "./diff-options.js";
import { invalidPatch } from "./invalid-patch.js";
import { changeSetFromPatch } from "./patch-parser.js";

function applyAddedRanges(
  metadata: ChangeSet,
  patch: ChangeSet,
  excludedPaths: ReadonlySet<string>,
): ChangeSet {
  for (const path of patch.files.keys()) {
    if (!metadata.files.has(path)) return invalidPatch();
  }
  // Without its patch, every line of a changed file would count as untouched.
  for (const file of patchedFiles(metadata, excludedPaths)) {
    if (!patch.files.has(file.path)) return invalidPatch();
  }
  return changeSetFromFiles(
    [...metadata.files.values()].map((file) => ({
      ...file,
      addedRanges: patch.files.get(file.path)?.addedRanges ?? [],
    })),
  );
}

export function addWholeFileLineRanges(
  changeSet: ChangeSet,
  lineCounts: ReadonlyMap<string, number>,
): ChangeSet {
  for (const [path, count] of lineCounts) {
    if (
      !changeSet.files.has(path) ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return invalidPatch();
    }
  }
  return changeSetFromFiles(
    [...changeSet.files.values()].map((file) => {
      const count = lineCounts.get(file.path);
      return count === undefined
        ? file
        : {
            ...file,
            addedRanges: count === 0 ? [] : [{ start: 1, end: count }],
          };
    }),
  );
}

// Keep each rename's source and destination together. The conservative byte
// budget also leaves room for the fixed arguments and platform encoding.
const PATHSPEC_BYTE_BUDGET = (process.platform === "win32" ? 24 : 128) * 1024;

/** The changed files whose patch is read. */
function patchedFiles(
  metadata: ChangeSet,
  excludedPaths: ReadonlySet<string>,
): readonly ChangedFile[] {
  return [...metadata.files.values()].filter(
    (file) => file.status !== "deleted" && !excludedPaths.has(file.path),
  );
}

/** Literal pathspecs for each changed text file, renames as a pair. */
function* textTargets(
  metadata: ChangeSet,
  excludedPaths: ReadonlySet<string>,
): Iterable<readonly string[]> {
  for (const file of patchedFiles(metadata, excludedPaths)) {
    yield [file.previousPath, file.path]
      .filter((path): path is string => path !== undefined)
      .map((path) => `:(literal)${path}`);
  }
}

function pathspecBytes(paths: readonly string[]): number {
  return paths.reduce((size, path) => size + Buffer.byteLength(path) + 3, 0);
}

interface LineRangeRequest {
  readonly metadata: ChangeSet;
  readonly excludedPaths: ReadonlySet<string>;
  readonly args: readonly string[];
  readonly options: Parameters<GitClient["run"]>[1];
  readonly byteBudget: number | undefined;
}

async function collectLineRanges(
  git: GitClient,
  request: LineRangeRequest,
): Promise<ChangeSet> {
  const { metadata, excludedPaths, args, options } = request;
  const patches = new Map<string, ChangedFile>();
  for (const targets of batchesWithinBytes(
    textTargets(metadata, excludedPaths),
    pathspecBytes,
    request.byteBudget ?? PATHSPEC_BYTE_BUDGET,
  )) {
    const patch = await git.run([...args, "--", ...targets.flat()], options);
    for (const [path, file] of changeSetFromPatch(patch.stdout).files) {
      if (patches.has(path)) return invalidPatch();
      patches.set(path, file);
    }
  }
  return applyAddedRanges(metadata, changeSetFromMap(patches), excludedPaths);
}

interface LineRangeOptions {
  readonly signal?: AbortSignal;
  readonly byteBudget?: number;
}

export async function addStagedLineRanges(
  git: GitClient,
  metadata: ChangeSet,
  excludedPaths: ReadonlySet<string>,
  { signal, byteBudget }: LineRangeOptions = {},
): Promise<ChangeSet> {
  return collectLineRanges(git, {
    metadata,
    excludedPaths,
    args: [...stagedDiffCommand(git), ...STAGED_DIFF_OPTIONS, "--text"],
    options: signal === undefined ? {} : { signal },
    byteBudget,
  });
}

export async function addCommitLineRanges(
  git: GitClient,
  metadata: ChangeSet,
  excludedPaths: ReadonlySet<string>,
  options: CommitRange & LineRangeOptions,
): Promise<ChangeSet> {
  const { baselineCommit, targetCommit, signal, byteBudget } = options;
  return collectLineRanges(git, {
    metadata,
    excludedPaths,
    args: ["diff", ...COMMIT_DIFF_OPTIONS, baselineCommit, targetCommit],
    options: commitDiffRunOptions(targetCommit, signal),
    byteBudget,
  });
}
