import { installedCliPath, shellQuotePath } from "../fix-command.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { sanitizeScanSourceIdentity } from "#src/features/analysis/index.js";

export function scanSourceIdentityLine(report: ScanReport): string | undefined {
  const source = sanitizeScanSourceIdentity(report);
  if (source.mergeParents !== undefined)
    return `${source.mode === "worktree" ? "Working-tree merge" : "Staged merge"} · parents ${source.mergeParents.map((parent) => parent.slice(0, 12)).join(" + ")}`;
  if (source.mode === "worktree")
    return "Working tree · staged, unstaged, and untracked files · Git index unchanged";
  if (source.mode !== "base" || source.requestedBase === undefined) {
    return undefined;
  }
  if (source.baseline === null || source.target === null) {
    return `Committed changes · base ${source.requestedBase} · unresolved`;
  }
  return `Committed changes · base ${source.requestedBase} · ${source.baseline.slice(0, 12)}..${source.target.slice(0, 12)}`;
}

export function emptyChangesCopy(report: ScanReport): string {
  return {
    base: "No committed changes. Scan passed.",
    worktree: "No working-tree changes. Scan passed.",
    index: "No staged changes. Commit allowed.",
  }[report.mode];
}

export function changedScopeLabel(mode: ScanReport["mode"]): string {
  return {
    base: "selected committed changes",
    worktree: "working-tree changes",
    index: "staged changes",
  }[mode];
}

export function selectedChangesLine(report: ScanReport): string | undefined {
  if (report.changeSummary === undefined || report.mergeParents !== undefined)
    return undefined;
  const { added, modified, deleted, renamed } = report.changeSummary;
  const scope = {
    base: "Committed",
    worktree: "Working-tree",
    index: "Staged",
  }[report.mode];
  return `${scope} changes: ${added} added · ${modified} modified · ${deleted} deleted · ${renamed} renamed`;
}

/** Explain the limits of a successful empty index selection without inferring Git's operation. */
export function emptyStagedGuidance(report: ScanReport): readonly string[] {
  if (
    report.mode !== "index" ||
    report.outcome !== "pass" ||
    report.changedFileCount !== 0 ||
    report.mergeParents !== undefined
  )
    return [];
  const path = installedCliPath(report.installedCliCommand);
  const scan =
    path === undefined
      ? "npx --no-install zedbee scan"
      : `node ${shellQuotePath(path)} scan`;
  return [
    "To check edits you have not staged:",
    `${scan} --working-tree`,
    "Committed content was not checked.",
    "After an amend, scan the last commit (if it has a parent) from the repository root:",
    `${scan} --base HEAD~1`,
    "For a rewritten series, use --base with the pre-stack base to scan the whole range.",
  ];
}
