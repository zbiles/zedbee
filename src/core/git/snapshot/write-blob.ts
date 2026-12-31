import { constants } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  realpath,
  symlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import { assertNotAborted, INVALID_BATCH_RESPONSE } from "../errors.js";
import type { GitBlobStream } from "./batch-object-stream.js";
import {
  containedPath,
  invalidSelectedPath,
  verifyDirectory,
} from "./contained-path.js";
import type { SnapshotEntry } from "./entries.js";
import { SnapshotError } from "./path.js";

/**
 * The folder one side of a snapshot is written into. Each folder is checked
 * when it is first used: a link planted there would send files elsewhere. A
 * folder swapped later is caught by the check that follows every write.
 */
export class SnapshotDestination {
  readonly #checked = new Set<string>();

  constructor(readonly root: string) {}

  /** Makes the folders above a file and returns where to write the file. */
  async prepare(repositoryPath: string): Promise<string> {
    await this.#check(this.root);
    let current = this.root;
    for (const part of repositoryPath.split("/").slice(0, -1)) {
      current = join(current, part);
      if (this.#checked.has(current)) continue;
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      await this.#check(current);
    }
    return containedPath(this.root, repositoryPath) ?? invalidSelectedPath();
  }

  async #check(folder: string): Promise<void> {
    if (this.#checked.has(folder)) return;
    await verifyDirectory(folder);
    this.#checked.add(folder);
  }
}

/** The leading bytes that identify a Git LFS pointer. */
class BlobPrefix {
  private readonly chunks: Buffer[] = [];
  private length = 0;

  add(chunk: Buffer): void {
    if (this.length >= LIMITS.git.lfsPointerPrefixBytes) return;
    const prefix = chunk.subarray(
      0,
      LIMITS.git.lfsPointerPrefixBytes - this.length,
    );
    this.chunks.push(Buffer.from(prefix));
    this.length += prefix.length;
  }

  bytes(): Buffer {
    return Buffer.concat(this.chunks, this.length);
  }
}

async function writeFully(handle: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const result = await handle.write(chunk, offset, chunk.length - offset);
    if (result.bytesWritten <= 0) {
      throw new Error("Zedbee could not write a snapshot blob.");
    }
    offset += result.bytesWritten;
  }
}

export async function writeRegularBlob(
  folder: SnapshotDestination,
  entry: SnapshotEntry,
  blob: GitBlobStream,
  signal?: AbortSignal,
): Promise<{ prefix: Buffer; containsNul: boolean }> {
  const destination = await folder.prepare(entry.path);
  const handle = await open(
    destination,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    entry.mode === "100755" ? 0o755 : 0o644,
  );
  const prefix = new BlobPrefix();
  let written = 0;
  let containsNul = false;
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error("Snapshot target is not a file.");
    for await (const chunk of blob.chunks) {
      assertNotAborted(signal);
      written += chunk.length;
      if (written > blob.size) {
        throw new Error(INVALID_BATCH_RESPONSE);
      }
      if (!containsNul && chunk.includes(0)) containsNul = true;
      prefix.add(chunk);
      await writeFully(handle, chunk);
    }
    if (written !== blob.size) {
      throw new Error(INVALID_BATCH_RESPONSE);
    }
    await handle.chmod(entry.mode === "100755" ? 0o755 : 0o644);
  } finally {
    await handle.close();
  }
  const metadata = await lstat(destination);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    (await realpath(destination)) !== destination
  ) {
    throw new SnapshotError(
      "INVALID_TEMP_PATH",
      "Zedbee refused a temporary snapshot file whose identity changed.",
    );
  }
  return { prefix: prefix.bytes(), containsNul };
}

export async function writeSymlinkBlob(
  folder: SnapshotDestination,
  entry: SnapshotEntry,
  blob: GitBlobStream,
  signal?: AbortSignal,
): Promise<void> {
  if (blob.size > LIMITS.git.symlinkTargetBytes) return invalidSelectedPath();
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of blob.chunks) {
    assertNotAborted(signal);
    length += chunk.length;
    if (length > blob.size) {
      throw new Error(INVALID_BATCH_RESPONSE);
    }
    chunks.push(Buffer.from(chunk));
  }
  if (length !== blob.size) {
    throw new Error(INVALID_BATCH_RESPONSE);
  }
  const bytes = Buffer.concat(chunks, length);
  if (bytes.includes(0)) return invalidSelectedPath();
  const destination = await folder.prepare(entry.path);
  const target = bytes.toString("utf8");
  if (!Buffer.from(target, "utf8").equals(bytes)) return invalidSelectedPath();
  await symlink(target, destination);
  await verifyDirectory(dirname(destination));
  if (!(await lstat(destination)).isSymbolicLink()) {
    throw new SnapshotError(
      "INVALID_TEMP_PATH",
      "Zedbee refused an invalid materialized symbolic link.",
    );
  }
}
