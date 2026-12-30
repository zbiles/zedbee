import { lstat } from "node:fs/promises";
import { join } from "node:path";

/** Whether project code ran and left its marker file behind. */
export async function markerExists(
  root: string,
  name: string,
): Promise<boolean> {
  try {
    await lstat(join(root, name));
    return true;
  } catch {
    return false;
  }
}
