import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isFileNotFound } from "../../../shared/path-errors.js";

/** Whether Git owns this folder. A packed or copied project has no `.git`. */
export async function isGitCheckout(root: string): Promise<boolean> {
  try {
    await lstat(join(root, ".git"));
    return true;
  } catch (error) {
    if (isFileNotFound(error)) return false;
    throw error;
  }
}
