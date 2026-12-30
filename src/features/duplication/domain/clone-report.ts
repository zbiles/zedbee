import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { ResolvedDuplicationPolicy } from "../../../core/configuration/resolved-config.js";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { createFallbackTokenHashes } from "./fallback-token-hashes.js";
import { duplicationInputPaths } from "../../../core/checks/applicability/duplication-paths.js";
import {
  missingCloneFragmentLocations,
  parseJscpdReport,
} from "./normalize-clone.js";
import type { ReportSource } from "../data/reported-path.js";
import { withJscpdReport } from "../data/run-jscpd.js";
import type { NormalizedDuplicationReport } from "../contract/types.js";

export interface SnapshotCloneReport {
  readonly report: NormalizedDuplicationReport;
  readonly files: readonly string[];
  readonly root: string;
}

/** Normalize a raw report, rejecting any clone outside the analyzed files. */
async function normalizeReport(
  rawReport: unknown,
  source: Required<ReportSource>,
): Promise<NormalizedDuplicationReport> {
  const allowed = new Set(source.sourceFiles);
  const missing = missingCloneFragmentLocations(rawReport, source);
  if (missing.some(({ location }) => !allowed.has(location.file))) {
    throw new Error("Duplication analysis failed.");
  }
  let fallbackTokenHashes: ReadonlyMap<number, string> = new Map();
  if (missing.length > 0) {
    const registry = await captureSnapshotRegistry(source.snapshotRoot, [
      ...new Set(missing.map(({ location }) => location.file)),
    ]);
    fallbackTokenHashes = await createFallbackTokenHashes(registry, missing);
  }
  const report = parseJscpdReport(rawReport, source, fallbackTokenHashes);
  if (
    report.clones.some((clone) =>
      clone.fragments.some(({ file }) => !allowed.has(file)),
    )
  ) {
    throw new Error("Duplication analysis failed.");
  }
  return report;
}

export async function collectCloneReport(
  context: CheckRunContext,
  side: SnapshotSide,
  policy: ResolvedDuplicationPolicy,
): Promise<SnapshotCloneReport> {
  const baseline = side === "baseline";
  const inspection = baseline
    ? context.baselineInspection
    : context.targetInspection;
  const root = await canonicalizeSnapshotRoot(
    baseline ? context.snapshots.baselineDir : context.snapshots.targetDir,
  );
  if (root !== inspection.snapshotRoot) {
    throw new Error("Duplication analysis failed.");
  }
  const workspace = findWorkspace(inspection, context.target.relativeRoot);
  const files =
    workspace === undefined
      ? []
      : await duplicationInputPaths(inspection, workspace);
  if (workspace === undefined || files.length === 0)
    return { report: { percentage: 0, clones: [] }, files: [], root };
  const source: Required<ReportSource> = {
    snapshotRoot: root,
    workspaceRoot: workspace.relativeRoot,
    sourceFiles: files,
  };
  const report = await withJscpdReport(
    {
      root,
      files,
      threshold: policy.threshold,
      settings: policy.settings,
      signal: context.signal,
    },
    (rawReport) => normalizeReport(rawReport, source),
  );
  return { report, files, root };
}
