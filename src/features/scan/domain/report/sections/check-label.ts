import { checkLabel } from "../../../../../core/catalog/check-label.js";
import type { CheckResult } from "../../../../../core/findings/types.js";
import { checkDefinition } from "../../../../../core/catalog/check-definitions.js";

export function findingCheckLabel(checkId: string): string {
  if (checkId === "zedbee") return "Zedbee";
  return checkDefinition(checkId)?.tool ?? checkId;
}

/** The check, and the workspace it ran in unless that is the root. */
export function checkName({ checkId, target }: CheckResult): string {
  const label = checkLabel(checkId);
  return target === undefined || target === "."
    ? label
    : `${label} (${target})`;
}
