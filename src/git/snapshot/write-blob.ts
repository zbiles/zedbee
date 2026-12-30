import { constants } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  realpath,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { LIMITS } from "../../settings/limits.js";
import { assertNotAborted } from "../errors.js";
import type { GitBlobStream } from "./batch-object-stream.js";
import {
  containedPath,
  invalidSelectedPath,
  verifyDirectory,
} from "./contained-path.js";
import type { SnapshotEntry } from "./entries.js";
import { SnapshotError } from "./path.js";

async function createParentDirectories(
  destinationRoot: string,
  repositoryPath: string,
): Promise<string> {
  await verifyDirectory(destinationRoot);
  let current = destinationRoot;
  for (const part of repositoryPath.split("/").slice(0, -1)) {
    current = join(current, part);
    try {
      await mkdir(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    await verifyDirectory(current);
  }
  return current;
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
  destinationRoot: string,
  entry: SnapshotEntry,
  blob: GitBlobStream,
  signal?: AbortSignal,
): Promise<{ prefix: Buffer; containsNul: boolean }> {
  await createParentDirectories(destinationRoot, entry.path);
  const destination = containedPath(destinationRoot, entry.path);
  if (destination === undefined) return invalidSelectedPath();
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
        throw new Error("Git returned an invalid batch object response.");
      }
      if (!containsNul && chunk.includes(0)) containsNul = true;
      prefix.add(chunk);
      await writeFully(handle, chunk);
    }
    if (written !== blob.size) {
      throw new Error("Git returned an invalid batch object response.");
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
  destinationRoot: string,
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
      throw new Error("Git returned an invalid batch object response.");
    }
    chunks.push(Buffer.from(chunk));
  }
  if (length !== blob.size) {
    throw new Error("Git returned an invalid batch object response.");
  }
  const bytes = Buffer.concat(chunks, length);
  await createParentDirectories(destinationRoot, entry.path);
  const destination = containedPath(destinationRoot, entry.path);
  if (destination === undefined || bytes.includes(0))
    return invalidSelectedPath();
  const target = bytes.toString("utf8");
  if (!Buffer.from(target, "utf8").equals(bytes)) return invalidSelectedPath();
  await symlink(target, destination);
  if (!(await lstat(destination)).isSymbolicLink()) {
    throw new SnapshotError(
      "INVALID_TEMP_PATH",
      "Zedbee refused an invalid materialized symbolic link.",
    );
  }
}
