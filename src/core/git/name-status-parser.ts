import {
  type ChangeSet,
  type ChangedFile,
  changeSetFromFiles,
} from "./change-set.js";
import { invalidPatch } from "./invalid-patch.js";
import { SnapshotError } from "./snapshot/path.js";

export function changeSetFromNameStatus(output: string): ChangeSet {
  if (output === "") return changeSetFromFiles([]);
  if (!output.endsWith("\0")) return invalidPatch();
  const fields = output.slice(0, -1).split("\0");
  const files: ChangedFile[] = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++];
    if (status === undefined) return invalidPatch();
    if (/^R\d{1,3}$/u.test(status)) {
      const previousPath = fields[index++];
      const path = fields[index++];
      if (!previousPath || !path) return invalidPatch();
      files.push({
        path,
        previousPath,
        status: "renamed",
        addedRanges: [],
      });
      continue;
    }
    const path = fields[index++];
    if (!path) return invalidPatch();
    if (status === "A") {
      files.push({ path, status: "added", addedRanges: [] });
    } else if (status === "D") {
      files.push({ path, status: "deleted", addedRanges: [] });
    } else if (status === "M" || status === "T") {
      files.push({ path, status: "modified", addedRanges: [] });
    } else if (status === "U") {
      throw new SnapshotError(
        "UNRESOLVED_INDEX",
        "Zedbee cannot read changes while the index has unresolved entries.",
      );
    } else {
      return invalidPatch();
    }
  }
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    return invalidPatch();
  }
  return changeSetFromFiles(files);
}
