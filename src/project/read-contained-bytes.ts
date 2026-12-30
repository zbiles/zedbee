import type { FileHandle } from "node:fs/promises";
import { LIMITS } from "../settings/limits.js";
import {
  ContainedFileSizeError,
  withValidatedContainedFile,
} from "./open-contained-file.js";
import type { ContainedFileReadOptions } from "./read-contained-file.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";

export function assertFileSizeLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new TypeError("Expected a non-negative safe file-size limit");
}

export async function readBoundedBytes(
  handle: FileHandle,
  repositoryPath: string,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const buffer = Buffer.allocUnsafe(
      Math.min(LIMITS.files.readChunkBytes, maxBytes - total + 1),
    );
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes)
      throw new ContainedFileSizeError(repositoryPath, maxBytes);
    chunks.push(buffer.subarray(0, bytesRead));
  }
  return Buffer.concat(chunks, total);
}

/** Fresh bounded acquisition for explicit immutable source views. */
export async function readContainedBytes(
  registry: SnapshotRegistry,
  repositoryPath: string,
  options: ContainedFileReadOptions & { readonly maxBytes: number },
): Promise<Buffer> {
  const { maxBytes } = options;
  assertFileSizeLimit(maxBytes);
  return withValidatedContainedFile(
    registry,
    repositoryPath,
    options,
    async (handle, size) => {
      if (size > BigInt(maxBytes))
        throw new ContainedFileSizeError(repositoryPath, maxBytes);
      return readBoundedBytes(handle, repositoryPath, maxBytes);
    },
  );
}
