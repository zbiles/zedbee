import type { ChangeSet } from "../../git/change-set.js";
import type { SnapshotSide } from "../../configuration/file-policy.js";

/** Only explicit changed endpoints can reach the Python analyzer. */
export function pythonChangedPaths(
  changes: ChangeSet,
  side: SnapshotSide,
): string[] {
  const paths: string[] = [];
  for (const file of changes.files.values()) {
    if (
      side === "baseline" &&
      (file.status === "added" ||
        file.status === "deleted" ||
        !/\.pyi?$/u.test(file.path))
    )
      continue;
    if (side === "target" && file.status === "deleted") continue;
    const path =
      side === "baseline" ? (file.previousPath ?? file.path) : file.path;
    if (/\.pyi?$/u.test(path)) paths.push(path);
  }
  return paths;
}
