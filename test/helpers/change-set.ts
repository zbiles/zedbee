import type { ChangeSet, ChangedFile } from "../../src/core/git/change-set.js";

export function changeSetOf(files: readonly ChangedFile[]): ChangeSet {
  const changed = new Map(files.map((file) => [file.path, file]));
  return {
    files: changed,
    isEmpty: changed.size === 0,
    containsAddedLine(file, line) {
      return (
        changed
          .get(file)
          ?.addedRanges.some(
            (range) => line >= range.start && line <= range.end,
          ) ?? false
      );
    },
  };
}
