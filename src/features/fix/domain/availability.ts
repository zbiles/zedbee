import type { FixPlan } from "../contract/types.js";

export function hasApplicableFixes(plan: FixPlan): boolean {
  return plan.items.some((item) => item.status !== "skipped");
}
