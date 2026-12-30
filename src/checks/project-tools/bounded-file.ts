import {
  openWithoutFollowing,
  readBoundedBytes,
} from "../../project/read-json.js";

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
