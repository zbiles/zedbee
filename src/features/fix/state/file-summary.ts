import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import { countLabel } from "../../../shared/count-label.js";
import type { FixPlanFile, FixPlanItem } from "../contract/types.js";

function fixCountsText(fixes: number, items: readonly FixPlanItem[]): string {
  const blocking = items.reduce((count, item) => count + item.blocking, 0);
  const warnings = items.reduce((count, item) => count + item.warnings, 0);
  return [
    countLabel(fixes, "fix", "fixes"),
    ...(blocking > 0 ? [countLabel(blocking, "blocking", "blocking")] : []),
    ...(warnings > 0 ? [countLabel(warnings, "warning")] : []),
  ].join(" · ");
}

export function skippedItems(items: readonly FixPlanItem[]) {
  return items.filter((item) => item.status === "skipped");
}

/** Says what applying the plan does to one file, if it changes the file. */
export function applyEffect(
  file: FixPlanFile,
  items: readonly FixPlanItem[],
): string | undefined {
  if (file.applicableFixes <= 0) return undefined;
  const applicable = items.filter((item) => item.status !== "skipped");
  if (!file.hasUnstagedChanges)
    return fixCountsText(file.applicableFixes, applicable);
  return applicable.some(
    (item) => checkDefinition(item.checkId)?.fixes === "format-file",
  )
    ? "format current working file (includes unstaged changes)"
    : "exact fixes preserve unrelated unstaged changes";
}
