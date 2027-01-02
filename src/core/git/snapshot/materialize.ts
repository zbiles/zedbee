import { INVALID_BATCH_RESPONSE } from "../errors.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { GitClient } from "../client.js";
import type { SnapshotEntry } from "./entries.js";
import type { UnsupportedIndexEntry } from "./pair.js";
import { SnapshotError, SnapshotNameClashError } from "./path.js";
import {
  SnapshotDestination,
  writeRegularBlob,
  writeSymlinkBlob,
} from "./write-blob.js";

function classifyBlob(
  entry: SnapshotEntry,
  bytes: Buffer,
  containsNul: boolean,
): UnsupportedIndexEntry | undefined {
  if (containsNul) {
    return { path: entry.path, kind: "binary" };
  }
  if (
    bytes
      .toString("utf8")
      .startsWith("version https://git-lfs.github.com/spec/v1\n")
  ) {
    return { path: entry.path, kind: "git-lfs-pointer" };
  }
  return undefined;
}

/** The file, or a folder above it, that has another spelling elsewhere. */
function findNameClash(
  path: string,
  entries: readonly SnapshotEntry[],
): readonly [name: string, otherName: string] | undefined {
  const parts = path.split("/");
  for (let depth = 1; depth <= parts.length; depth++) {
    const name = parts.slice(0, depth).join("/");
    for (const entry of entries) {
      const otherName = entry.path.split("/").slice(0, depth).join("/");
      if (otherName !== name && otherName.toLowerCase() === name.toLowerCase())
        return [name, otherName];
    }
  }
  return undefined;
}

/** A disk that ignores letter case refuses the second spelling of a name. */
function throwWriteFailure(
  error: unknown,
  { path }: SnapshotEntry,
  entries: readonly SnapshotEntry[],
): never {
  const refused =
    (error as NodeJS.ErrnoException).code === "EEXIST" ||
    (error instanceof SnapshotError && error.code === "INVALID_TEMP_PATH");
  const clash = refused ? findNameClash(path, entries) : undefined;
  if (clash !== undefined) throw new SnapshotNameClashError(...clash);
  throw error;
}

export async function materializeEntries(
  git: GitClient,
  entries: readonly SnapshotEntry[],
  destinationRoot: string,
  signal?: AbortSignal,
): Promise<UnsupportedIndexEntry[]> {
  const unsupported: UnsupportedIndexEntry[] = entries.flatMap((entry) =>
    entry.mode === "160000"
      ? [{ path: entry.path, kind: "submodule" as const }]
      : [],
  );
  const options = signal === undefined ? {} : { signal };
  const blobs = entries.filter((entry) => entry.mode !== "160000");
  const folder = new SnapshotDestination(destinationRoot);
  let entryIndex = 0;
  await git.streamBlobs(
    blobs.map((entry) => entry.objectId),
    async (blob) => {
      const entry = blobs[entryIndex];
      entryIndex += 1;
      if (entry === undefined || blob.objectId !== entry.objectId) {
        throw new Error(INVALID_BATCH_RESPONSE);
      }
      if (entry.mode === "120000") {
        await writeSymlinkBlob(folder, entry, blob, signal).catch(
          (error: unknown) => throwWriteFailure(error, entry, blobs),
        );
        return;
      }
      const { prefix, containsNul } = await writeRegularBlob(
        folder,
        entry,
        blob,
        signal,
      ).catch((error: unknown) => throwWriteFailure(error, entry, blobs));
      const unsupportedEntry = classifyBlob(entry, prefix, containsNul);
      if (unsupportedEntry !== undefined) unsupported.push(unsupportedEntry);
    },
    options,
  );
  if (entryIndex !== blobs.length) {
    throw new Error(INVALID_BATCH_RESPONSE);
  }
  return unsupported.sort(
    (left, right) =>
      compareCodeUnits(left.path, right.path) ||
      compareCodeUnits(left.kind, right.kind),
  );
}
