import { defined } from "../../../../shared/defined.js";
import { type ScanMode } from "../../../../core/catalog/scan-mode.js";
import {
  isGitObjectId,
  safeRequestedBase,
} from "../../../../core/git/comparison/base-ref.js";

export interface ScanSourceIdentity {
  readonly mode: ScanMode;
  readonly baseline: "HEAD" | string | null;
  readonly target: "index" | "worktree" | string | null;
  readonly requestedBase?: string;
  readonly mergeParents?: readonly string[];
}

/** Identity of a scan that reads an index: the staged one or a working copy. */
export function indexSourceIdentity(
  workingTree: boolean | undefined,
  baseline: ScanSourceIdentity["baseline"],
): ScanSourceIdentity {
  const mode = workingTree === true ? "worktree" : "index";
  return { mode, baseline, target: mode };
}

export function sanitizeScanSourceIdentity(
  source: ScanSourceIdentity,
): ScanSourceIdentity {
  if (source.mode === "base") {
    const requestedBase = safeRequestedBase(source.requestedBase);
    return {
      mode: "base",
      baseline: isGitObjectId(source.baseline) ? source.baseline : null,
      target: isGitObjectId(source.target) ? source.target : null,
      ...defined({ requestedBase }),
    };
  }
  const mode = source.mode === "worktree" ? "worktree" : "index";
  return {
    mode,
    baseline:
      source.baseline === "HEAD" || isGitObjectId(source.baseline)
        ? source.baseline
        : null,
    target: mode,
    ...(Array.isArray(source.mergeParents) &&
    source.mergeParents.length >= 2 &&
    source.mergeParents.length <= 101 &&
    source.mergeParents.every(isGitObjectId)
      ? { mergeParents: Object.freeze([...source.mergeParents]) }
      : {}),
  };
}
