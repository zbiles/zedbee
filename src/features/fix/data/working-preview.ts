import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import type { CheckFixCandidate } from "../../../core/checks/contract/fix-candidate.js";
import { batchesWithinBytes } from "../../../core/git/byte-batches.js";
import type { GitClient } from "../../../core/git/client.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { readContainedBytes } from "../../../core/files/read-contained-bytes.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { readonlyMap } from "../../../shared/immutable-map.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { decodeLosslessUtf8 } from "../../../shared/utf8.js";
import type { WorkingFilePreview } from "../contract/types.js";

export interface WorkingPreviewDependencies {
  changedWorkingFiles?: typeof changedWorkingFiles;
  hasUnstagedChanges?(
    git: GitClient,
    file: string,
    signal: AbortSignal,
  ): Promise<boolean>;
}

function previewBudgetError(): Error {
  return new Error(
    "Zedbee working-file previews exceeded the source byte budget.",
  );
}

interface IndexEntry {
  readonly objectId: string;
  readonly mode: string;
}

async function selectedIndexEntries(
  git: GitClient,
  previews: ReadonlyMap<string, WorkingFilePreview>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, IndexEntry>> {
  const entries = new Map<string, IndexEntry>();
  for (const files of batchesWithinBytes(
    previews.keys(),
    (file) => Buffer.byteLength(file, "utf8") + 12,
    LIMITS.fixes.statusPathBytes,
  )) {
    const result = await git.run(
      [
        "ls-files",
        "--stage",
        "-z",
        "--",
        ...files.map((file) => `:(literal)${file}`),
      ],
      { signal },
    );
    for (const record of result.stdout.split("\0")) {
      if (record === "") continue;
      const match =
        /^([0-7]{6}) ([\da-f]{40}|[\da-f]{64}) ([0-3])\t([\s\S]+)$/u.exec(
          record,
        );
      if (match === null || match[3] !== "0" || !previews.has(match[4]!)) {
        throw new Error("Zedbee could not read the selected-index file state.");
      }
      entries.set(match[4]!, { objectId: match[2]!, mode: match[1]! });
    }
  }
  return entries;
}

async function hashSource(
  chunks: AsyncIterable<Buffer>,
  signal: AbortSignal,
): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    digest.update(chunk);
  }
  return digest.digest("hex");
}

/** Compares captured working bytes with raw blobs from the selected index.
 * No worktree-aware Git operation is allowed here: even diff --no-textconv can
 * run clean filters while refreshing working-file content.
 */
export async function changedWorkingFiles(
  git: GitClient,
  previews: ReadonlyMap<string, WorkingFilePreview>,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const entries = await selectedIndexEntries(git, previews, signal);
  const changed = new Set<string>();
  const filesByObject = new Map<string, string[]>();
  for (const [file, preview] of previews) {
    const entry = entries.get(file);
    if (entry === undefined || !["100644", "100755"].includes(entry.mode)) {
      changed.add(file);
      continue;
    }
    if ((entry.mode === "100755") !== ((preview.mode & 0o111) !== 0))
      changed.add(file);
    const files = filesByObject.get(entry.objectId);
    if (files === undefined) filesByObject.set(entry.objectId, [file]);
    else files.push(file);
  }
  let stagedBytes = 0;
  await git.streamBlobs(
    [...filesByObject.keys()],
    async (blob) => {
      stagedBytes += blob.size;
      if (
        blob.size > LIMITS.fixes.fileBytes ||
        stagedBytes > LIMITS.fixes.previewBytes
      )
        throw previewBudgetError();
      const sha256 = await hashSource(blob.chunks, signal);
      for (const file of filesByObject.get(blob.objectId) ?? []) {
        if (previews.get(file)!.sha256 !== sha256) changed.add(file);
      }
    },
    { signal },
  );
  return changed;
}

/** Stops scheduling after failure and owns every in-flight task until it settles. */
export async function mapPreviewFiles<T>(
  files: readonly string[],
  signal: AbortSignal,
  read: (file: string) => Promise<T>,
): Promise<readonly T[]> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const results = new Array<T>(files.length);
  const worker = async () => {
    while (!failed && next < files.length) {
      const index = next++;
      try {
        signal.throwIfAborted();
        results[index] = await read(files[index]!);
        signal.throwIfAborted();
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  };
  await Promise.allSettled(
    Array.from(
      { length: Math.min(files.length, LIMITS.fixes.previewConcurrency) },
      worker,
    ),
  );
  if (failed) throw failure;
  return results;
}

interface WorkingPreviews {
  readonly files: ReadonlyMap<string, WorkingFilePreview>;
  /** Why each remaining file cannot be fixed. The other files still can. */
  readonly unreadable: ReadonlyMap<string, string>;
}

/** One working file cannot be fixed. Its message is shown to the user. */
class UnreadableWorkingFile extends Error {}

async function readWorkingFile(
  root: string,
  file: string,
  reserveBytes: (size: number) => void,
): Promise<{ bytes: Buffer; content: string; mode: number }> {
  // One at a time: a link that leads nowhere fails the whole capture.
  const registry = await captureSnapshotRegistry(root, [file]).catch(() => {
    throw new UnreadableWorkingFile("The working file could not be read.");
  });
  const entry = registry.exact(file);
  if (entry === undefined)
    throw new UnreadableWorkingFile("The working file is missing.");
  if (entry.kind !== "file" || entry.targetKind !== "file")
    throw new UnreadableWorkingFile("The working file is not a regular file.");
  const metadata = await lstat(entry.canonicalPath).catch(() => {
    throw new UnreadableWorkingFile("The working file could not be read.");
  });
  if (!metadata.isFile())
    throw new UnreadableWorkingFile("The working file is not a regular file.");
  if (metadata.size > LIMITS.fixes.fileBytes)
    throw new UnreadableWorkingFile("The working file is too large to fix.");
  reserveBytes(metadata.size);
  const bytes = await readContainedBytes(registry, file, {
    maxBytes: metadata.size,
  }).catch(() => {
    throw new UnreadableWorkingFile("The working file could not be read.");
  });
  try {
    const content = decodeLosslessUtf8(bytes);
    return { bytes, content, mode: metadata.mode & 0o777 };
  } catch {
    throw new UnreadableWorkingFile("The working file is not valid UTF-8.");
  }
}

export async function workingFilePreviews(
  repositoryRoot: string,
  candidates: readonly CheckFixCandidate[],
  {
    git,
    signal,
    dependencies,
  }: {
    readonly git: GitClient;
    readonly signal: AbortSignal;
    readonly dependencies: WorkingPreviewDependencies;
  },
): Promise<WorkingPreviews> {
  const files = [
    ...new Set(candidates.map((candidate) => candidate.file)),
  ].sort(compareCodeUnits);
  if (files.length === 0)
    return { files: readonlyMap([]), unreadable: new Map() };
  signal.throwIfAborted();
  const root = await canonicalizeSnapshotRoot(repositoryRoot);
  let reservedBytes = 0;
  const unreadable = new Map<string, string>();
  const read = await mapPreviewFiles(files, signal, async (file) => {
    try {
      const { bytes, content, mode } = await readWorkingFile(
        root,
        file,
        // Reserve before reading, and reject growth beyond the reserved size.
        (size) => {
          reservedBytes += size;
          if (reservedBytes > LIMITS.fixes.previewBytes)
            throw previewBudgetError();
        },
      );
      signal.throwIfAborted();
      const preview: WorkingFilePreview = Object.freeze({
        path: file,
        sha256: sha256Hex(bytes),
        content,
        mode,
        hasUnstagedChanges:
          dependencies.changedWorkingFiles === undefined &&
          dependencies.hasUnstagedChanges !== undefined
            ? await dependencies.hasUnstagedChanges(git, file, signal)
            : false,
      });
      return [[file, preview] as const];
    } catch (error) {
      if (!(error instanceof UnreadableWorkingFile)) throw error;
      unreadable.set(file, error.message);
      return [];
    }
  });
  const previews = read.flat();
  const captured = readonlyMap(previews);
  const status =
    dependencies.changedWorkingFiles ??
    (dependencies.hasUnstagedChanges === undefined
      ? changedWorkingFiles
      : undefined);
  if (status === undefined) return { files: captured, unreadable };
  const changed = await status(git, captured, signal);
  const compared = readonlyMap(
    previews.map(
      ([file, preview]) =>
        [
          file,
          Object.freeze({ ...preview, hasUnstagedChanges: changed.has(file) }),
        ] as const,
    ),
  );
  return { files: compared, unreadable };
}
