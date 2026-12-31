import { compareCodeUnits } from "../../shared/compare.js";

export interface LineRange {
  start: number;
  end: number;
}

export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  addedRanges: readonly LineRange[];
}

export interface ChangeSet {
  files: ReadonlyMap<string, ChangedFile>;
  isEmpty: boolean;
  containsAddedLine(file: string, line: number): boolean;
}

export function mergeLineRanges(ranges: readonly LineRange[]): LineRange[] {
  const sorted = ranges
    .map((range) => ({ ...range }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: LineRange[] = [];

  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous === undefined || range.start > previous.end + 1) {
      merged.push(range);
    } else {
      previous.end = Math.max(previous.end, range.end);
    }
  }

  return merged;
}

/** The lines both sets of ranges cover. */
export function intersectRanges(
  left: readonly LineRange[],
  right: readonly LineRange[],
): LineRange[] {
  const intersections: LineRange[] = [];
  for (const range of left) {
    for (const other of right) {
      const start = Math.max(range.start, other.start);
      const end = Math.min(range.end, other.end);
      if (start <= end) {
        intersections.push({ start, end });
      }
    }
  }
  return mergeLineRanges(intersections);
}

export function changeSetFromFiles(
  changedFiles: readonly ChangedFile[],
): ChangeSet {
  const files = new Map(changedFiles.map((file) => [file.path, file]));
  const orderedFiles = new Map(
    [...files].sort(([left], [right]) => compareCodeUnits(left, right)),
  );

  return changeSetFromMap(orderedFiles);
}

export function changeSetFromMap(
  files: ReadonlyMap<string, ChangedFile>,
  isEmpty = files.size === 0,
): ChangeSet {
  return {
    files,
    isEmpty,
    containsAddedLine(file, line) {
      return (
        (
          files.get(file) ?? files.get(file.replaceAll("\\", "/"))
        )?.addedRanges.some(({ start, end }) => start <= line && line <= end) ??
        false
      );
    },
  };
}
