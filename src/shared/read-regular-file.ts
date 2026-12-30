import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

/**
 * Reads a whole ordinary file of at most `maxBytes`. Refuses links, pipes and
 * anything replaced or resized while it is read.
 */
export async function readRegularFile(
  path: string,
  maxBytes: number,
): Promise<Buffer> {
  const named = await lstat(path, { bigint: true });
  if (!named.isFile() || named.size > BigInt(maxBytes))
    throw new Error("Expected a regular file within the size limit");
  const handle = await open(
    path,
    // Windows has neither flag; the identity check below covers it.
    constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.size !== named.size ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino
    )
      throw new Error("File changed while reading");
    const size = Number(opened.size);
    const bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error("File changed while reading");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
