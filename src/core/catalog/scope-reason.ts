/** Why a check covers a whole workspace rather than only what changed. */
export const SCOPE_REASONS = {
  policy: "Whole workspace, because this check is set to always run.",
  merge: "Whole workspace, because a merge can affect any file.",
  inputs:
    "Whole workspace, because a changed file can affect any other file in it.",
  projectConfig:
    "Whole workspace, because the project's own ESLint setup does not show which files the change affects.",
  global:
    "Whole workspace, because global declarations or reference comments can affect any file.",
  unavailable:
    "Whole workspace, because the files that the change affects could not be worked out.",
} as const;
export type ScopeReason = keyof typeof SCOPE_REASONS;
export function sanitizeScopeReason(value: unknown): ScopeReason {
  if (typeof value !== "string" || !Object.hasOwn(SCOPE_REASONS, value))
    throw new TypeError("Invalid analysis scope reason");
  return value as ScopeReason;
}
