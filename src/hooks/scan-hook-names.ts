export type ScanHookName = "pre-commit" | "pre-merge-commit";

export const SCAN_HOOK_NAMES = Object.freeze([
  "pre-commit",
  "pre-merge-commit",
] as const);
