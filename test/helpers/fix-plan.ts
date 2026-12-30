import type {
  FixPlanFile,
  FixPlanItem,
} from "../../src/features/fix/contract/types.js";

/** A file whose planned fixes can all be applied, unless told otherwise. */
export function fixPlanFile(
  file: Pick<FixPlanFile, "path" | "fixes"> & Partial<FixPlanFile>,
): FixPlanFile {
  return {
    applicableFixes: file.fixes,
    skippedFixes: 0,
    status: "applicable",
    reasons: [],
    hasUnstagedChanges: false,
    ...file,
  };
}

/** One applicable lint fix, unless told otherwise. */
export function fixPlanItem(
  item: Pick<FixPlanItem, "file" | "findingIds"> & Partial<FixPlanItem>,
): FixPlanItem {
  return {
    checkId: "lint",
    scope: "finding",
    fixes: item.findingIds.length,
    blocking: 0,
    warnings: 0,
    status: "applicable",
    ...item,
  };
}
