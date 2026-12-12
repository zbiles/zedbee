import { installedCliPath, shellQuotePath } from "./fix-command.js";
import type { ScanReport } from "../scan/report.js";
import { sanitizeScanSourceIdentity } from "../scan/source-mode.js";

export function scanSourceIdentityLine(report: ScanReport): string | undefined {
  const source = sanitizeScanSourceIdentity(report);
  if (source.mergeParents !== undefined)
    return `Staged merge · parents ${source.mergeParents.map((parent) => parent.slice(0, 12)).join(" + ")}`;
  if (source.mode !== "base" || source.requestedBase === undefined) {
    return undefined;
  }
  if (source.baseline === null || source.target === null) {
    return `Committed changes · base ${source.requestedBase} · unresolved`;
  }
  return `Committed changes · base ${source.requestedBase} · ${source.baseline.slice(0, 12)}..${source.target.slice(0, 12)}`;
}

export function emptyChangesCopy(report: ScanReport): string {
  return report.mode === "base"
    ? "No committed changes. Scan passed."
    : "No staged changes. Commit allowed.";
}

export function changedScopeLabel(mode: ScanReport["mode"]): string {
  return mode === "base" ? "selected committed changes" : "staged changes";
}

export function selectedChangesLine(report: ScanReport): string | undefined {
  if (report.changeSummary === undefined || report.mergeParents !== undefined)
    return undefined;
  const { added, modified, deleted, renamed } = report.changeSummary;
  return `${report.mode === "base" ? "Committed" : "Staged"} changes: ${added} added · ${modified} modified · ${deleted} deleted · ${renamed} renamed`;
}

/** Explain the limits of a successful empty index selection without inferring Git's operation. */
export function emptyStagedGuidance(report: ScanReport): readonly string[] {
  if (
    report.mode === "base" ||
    report.outcome !== "pass" ||
    report.changedFileCount !== 0 ||
    report.mergeParents !== undefined
  )
    return [];
  const path = installedCliPath(report.installedCliCommand);
  const scan =
    path === undefined
      ? "npx --no-install zedbee scan --base HEAD~1"
      : `node ${shellQuotePath(path)} scan --base HEAD~1`;
  return [
    "Committed content was not checked.",
    "After an amend, scan the last commit (if it has a parent) from the repository root:",
    scan,
    "For a rewritten series, use --base with the pre-stack base to scan the whole range.",
  ];
}
