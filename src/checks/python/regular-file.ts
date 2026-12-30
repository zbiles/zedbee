import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

/** Read an ordinary file through a bounded, nonblocking descriptor. */
export async function readRegularFile(
  path: string,
  limit: number,
): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > limit) throw new Error("Invalid file");
  const handle = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.size > limit ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino
    )
      throw new Error("Invalid file");
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("File changed while reading");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
