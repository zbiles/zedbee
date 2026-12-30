export const SCOPE_REASONS = {
  policy: "Whole workspace: the check is configured to always run.",
  merge:
    "Whole workspace: the merge comparison requires project-wide coverage.",
  inputs:
    "Whole workspace: configuration, dependency, other changed inputs, or unclassified paths require broader analysis.",
  projectConfig:
    "Whole workspace: narrow project ESLint coverage could not be established.",
  global:
    "Whole workspace: global declarations or local reference directives can affect unrelated files.",
  unavailable:
    "Whole workspace: affected-file coverage could not be established for both snapshots.",
} as const;
export type ScopeReason = keyof typeof SCOPE_REASONS;
export function sanitizeScopeReason(value: unknown): ScopeReason {
  if (typeof value !== "string" || !Object.hasOwn(SCOPE_REASONS, value))
    throw new TypeError("Invalid analysis scope reason");
  return value as ScopeReason;
}
