import { resultForProgress } from "../../../core/checks/results/progress-result.js";
import { summarizeChecks } from "../../../core/findings/summarize.js";
import type { CheckResult } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import {
  MergeComparisonError,
  resolveMergeComparison,
} from "../data/comparison/merge.js";
import type { SelectedIndexComparison } from "../../../core/git/comparison/selected.js";
import { bootstrapGitPolicy } from "../../../core/git/resource-policy.js";
import { joinSnapshotReaders } from "../../../core/git/snapshot/work.js";
import { Environment } from "../../../shared/settings/environment.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { mergeChecks } from "./merge-checks.js";
import {
  announceParent,
  cleanupFailureReport,
  comparisonChanges,
  parentScanOptions,
  snapshotCleanupFailed,
} from "./merge-parent-scan.js";
import { MergeScanRun } from "./merge-scan-run.js";
import { scanOutcome } from "../../analysis/index.js";
import { announceScanPhase } from "../../analysis/index.js";
import type { ScanReport } from "../../reports/index.js";
import type {
  RunScanDependencies,
  RunScanOptions,
} from "./run-scan-options.js";

/** The resolved merge, with each parent's own changes in parent order. */
interface MergeInputs {
  readonly parents: readonly string[];
  readonly tree: string;
  readonly changes: readonly ChangeSet[];
}

type ScanParent = (options: RunScanOptions) => Promise<ScanReport>;

/** Resolve the merge and each parent's changes, or undefined without a merge. */
async function readMergeInputs(
  run: MergeScanRun,
  onUnmergedSelection?: (selection: SelectedIndexComparison) => void,
): Promise<MergeInputs | undefined> {
  const { options, dependencies } = run;
  if (options.baseRef !== undefined)
    throw new MergeComparisonError("MERGE_PARENTS_INVALID");
  const resourcePolicy = bootstrapGitPolicy(options);
  let git = dependencies.createGitClient(options.repositoryRoot, {
    resourcePolicy,
  });
  if (dependencies.captureIndexComparison !== undefined) {
    run.selected = await dependencies.captureIndexComparison(
      git,
      options.signal,
    );
    git = run.selected.bind(git);
  }
  announceScanPhase(options.onEvent, "baseline-resolution", dependencies.clock);
  const comparison = await resolveMergeComparison(
    git,
    options.mergeEnvironment ?? Environment.current.variables,
    options.merge === "required",
    options.signal,
  );
  if (comparison === undefined) {
    if (run.selected !== undefined && onUnmergedSelection !== undefined) {
      onUnmergedSelection(run.selected);
      run.selected = undefined;
    }
    return undefined;
  }
  const { parents, tree } = comparison;
  run.parents = parents;
  announceScanPhase(options.onEvent, "change-discovery", dependencies.clock);
  const changes = await joinSnapshotReaders(
    parents.map((parent) =>
      dependencies.readCommitChangeSet(git, parent, tree, options.signal),
    ),
  );
  return { parents, tree, changes };
}

function announceMergedChecks(
  { options, dependencies }: MergeScanRun,
  checks: readonly CheckResult[],
): void {
  const announced = new Set<string>();
  for (const result of checks) {
    const target = result.target ?? ".";
    const key = JSON.stringify([result.checkId, target]);
    // A note about files left out must not replace what the check found.
    if (announced.has(key)) continue;
    announced.add(key);
    try {
      options.onEvent?.({
        type: "check-completed",
        checkId: result.checkId,
        target,
        timestamp: dependencies.clock(),
        result: resultForProgress(result),
      });
    } catch {
      // Display observers must not change the merge outcome.
    }
  }
}

function combineParentReports(
  run: MergeScanRun,
  reports: readonly ScanReport[],
  parents: readonly string[],
): ScanReport {
  const checks = mergeChecks(reports);
  announceMergedChecks(run, checks);
  const summary = summarizeChecks(checks);
  const blockingIncomplete =
    reports.some((report) => report.exitCode === 2) ||
    checks.some(
      (check) =>
        check.status === "incomplete" &&
        check.incompleteDisposition === "block",
    );
  const { changeSummary: _pairwiseSummary, ...firstReport } = reports[0]!;
  const partlyStagedPaths = [
    ...new Set(reports.flatMap((report) => report.partlyStagedPaths ?? [])),
  ].sort(compareCodeUnits);
  return {
    ...firstReport,
    ...(partlyStagedPaths.length === 0 ? {} : { partlyStagedPaths }),
    mergeParents: parents,
    checks,
    summary,
    ...scanOutcome(summary, blockingIncomplete),
    startedAt: run.startedAt,
    durationMs: run.elapsedMs(),
    networkDisclosures: reports.flatMap((report) => report.networkDisclosures),
  };
}

/** Scan the target against each parent in turn and combine their reports. */
async function compareParents(
  run: MergeScanRun,
  { parents, tree, changes }: MergeInputs,
  scan: ScanParent,
): Promise<ScanReport> {
  const reports: ScanReport[] = [];
  for (const [index, parent] of parents.entries()) {
    run.options.signal?.throwIfAborted();
    announceParent(run, index, parents.length);
    const changeSet = comparisonChanges(changes[index]!, changes);
    const report = await scan(
      parentScanOptions(run, { parent, tree, changeSet }),
    );
    reports.push(report);
    if (snapshotCleanupFailed(report))
      return cleanupFailureReport(report, parents);
  }
  return combineParentReports(run, reports, parents);
}

export async function runMergeScan(
  options: RunScanOptions,
  dependencies: RunScanDependencies,
  scan: (options: RunScanOptions) => Promise<ScanReport>,
  onUnmergedSelection?: (selection: SelectedIndexComparison) => void,
): Promise<ScanReport | undefined> {
  const run = new MergeScanRun(options, dependencies);
  try {
    const inputs = await readMergeInputs(run, onUnmergedSelection);
    if (inputs === undefined) return undefined;
    run.completed = await compareParents(run, inputs, scan);
    return run.completed;
  } catch (error) {
    return run.fail(error);
  } finally {
    const cleanupFailure = await run.release();
    if (cleanupFailure !== undefined) return cleanupFailure;
  }
}
