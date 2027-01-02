import type { ChangeSet } from "#src/core/git/change-set.js";
import { renamedPaths } from "./renamed-paths.js";

/** A file's name on the new side, given its name on one of the sides. */
export type CurrentPath = (path: string) => string;

/**
 * How each side's files are named when old and new problems are paired. An old
 * file goes by its new name, so renaming it does not make its problems new.
 * Undefined without renames, when the names already match.
 */
export function currentPaths(
  files: ChangeSet["files"],
): Readonly<Record<"baseline" | "target", CurrentPath>> | undefined {
  const renames = renamedPaths(files);
  return renames.size === 0
    ? undefined
    : {
        baseline: (path) => renames.get(path) ?? path,
        target: (path) => path,
      };
}
