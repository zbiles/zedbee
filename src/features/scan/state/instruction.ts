import { gatesCommit } from "#src/core/catalog/scan-mode.js";
import type { ScanReport } from "#src/features/reports/index.js";

export function instructionFor({ outcome, mode }: ScanReport): string {
  if (outcome === "pass") {
    return gatesCommit(mode) ? "✓ Commit allowed." : "✓ Scan passed.";
  }
  if (outcome !== "blocked") {
    return "✕ Restore the incomplete check, then scan again.";
  }
  if (mode === "base") {
    return "✕ Resolve the findings above, then scan the updated committed changes.";
  }
  return gatesCommit(mode)
    ? "✕ Resolve the findings above, then stage the result."
    : "✕ Resolve the findings above, then scan the working tree again.";
}
