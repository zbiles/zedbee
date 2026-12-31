import {
  type ChangeSet,
  type ChangedFile,
  changeSetFromFiles,
} from "../../../core/git/change-set.js";
import type { ScanFailureInput } from "../../../core/git/snapshot/cleanup-failure.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { UNSAFE_PATH_CHARACTER } from "../../../shared/repository-path.js";
import { unsupportedNameFailure } from "./unsupported-inputs.js";

const isUnprintable = (path: string) => UNSAFE_PATH_CHARACTER.test(path);

/**
 * Leaves out names that are going away, since only the new side is checked. A
 * file renamed from such a name counts as added.
 */
export function withoutRemovedUnprintableNames(
  changeSet: ChangeSet,
): ChangeSet {
  const files = [...changeSet.files.values()];
  const isRemoved = ({ path, previousPath, status }: ChangedFile) =>
    isUnprintable(status === "deleted" ? path : (previousPath ?? ""));
  if (!files.some(isRemoved)) return changeSet;
  return changeSetFromFiles(
    files.flatMap((file) => {
      if (!isRemoved(file)) return [file];
      if (file.status === "deleted") return [];
      const { path, addedRanges } = file;
      return [{ path, status: "added" as const, addedRanges }];
    }),
  );
}

/** Policies cannot be resolved for these names, so they are refused first. */
export function unprintableNameFailures(
  changeSet: ChangeSet,
): readonly ScanFailureInput[] {
  return [...changeSet.files.keys()]
    .filter(isUnprintable)
    .sort(compareCodeUnits)
    .map(unsupportedNameFailure);
}
