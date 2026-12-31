import { defined } from "../../../../../shared/defined.js";
import type { ScanSourceIdentity } from "../../../../analysis/index.js";

export function sourceIdentityFields(
  source: ScanSourceIdentity,
): Record<string, unknown> {
  return {
    mode: source.mode,
    baseline: source.baseline,
    target: source.target,
    ...defined({
      mergeParents: source.mergeParents,
      requestedBase: source.requestedBase,
    }),
  };
}
