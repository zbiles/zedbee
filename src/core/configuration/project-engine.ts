import type { ResolvedCheckPolicy } from "./resolved-config.js";

/** Whether a policy selects the project's own tool over the managed one. */
export function usesProjectEngine(
  policy: Readonly<ResolvedCheckPolicy>,
): boolean {
  return "engine" in policy && policy.engine === "project";
}
