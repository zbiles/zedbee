import { openWithoutFollowing } from "../../project/open-contained-file.js";
import { readBoundedBytes } from "../../project/read-contained-bytes.js";

/** Reads an installed file, refusing links and anything over the limit. */
export async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<Buffer> {
  const handle = await openWithoutFollowing(path);
  try {
    return await readBoundedBytes(handle, path, maxBytes);
  } finally {
    await handle.close();
  }
}
