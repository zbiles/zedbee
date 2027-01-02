export const SCAN_HOOK_NAMES = Object.freeze([
  "pre-commit",
  "pre-merge-commit",
] as const);

export type ScanHookName = (typeof SCAN_HOOK_NAMES)[number];
