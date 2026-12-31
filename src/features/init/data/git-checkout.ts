import { join } from "node:path";
import { lstatIfPresent } from "../../../shared/path-errors.js";

/** Whether Git owns this folder. A packed or copied project has no `.git`. */
export async function isGitCheckout(root: string): Promise<boolean> {
  return (await lstatIfPresent(join(root, ".git"))) !== undefined;
}
