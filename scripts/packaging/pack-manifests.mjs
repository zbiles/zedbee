import { lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** npm's generated hidden lock can omit dependency `files` metadata. Remove
 * only that cache so Arborist reads installed manifests for each release pack. */
export function refreshPackManifests(root) {
  const directory = join(root, "node_modules");
  let modules;
  try {
    modules = lstatSync(directory);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!modules.isDirectory())
    throw new Error("Expected a real node_modules directory for packaging.");
  const hiddenLock = join(directory, ".package-lock.json");
  let stat;
  try {
    stat = lstatSync(hiddenLock);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!stat.isFile())
    throw new Error("Expected npm's hidden lockfile to be a regular file.");
  try {
    unlinkSync(hiddenLock);
  } catch (error) {
    // Another packaging process may have already invalidated the same cache.
    if (error?.code !== "ENOENT") throw error;
  }
}
