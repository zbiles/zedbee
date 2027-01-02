import type { ChangeSet } from "#src/core/git/change-set.js";

/** Maps each renamed file's previous path to its new path. */
export function renamedPaths(files: ChangeSet["files"]): Map<string, string> {
  const renames = new Map<string, string>();
  for (const file of files.values()) {
    if (file.status === "renamed" && file.previousPath !== undefined)
      renames.set(file.previousPath, file.path);
  }
  return renames;
}
