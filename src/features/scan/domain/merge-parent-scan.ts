import { checkProgressStatus } from "#src/features/check-engine/index.js";
import { summarizeChecks } from "#src/core/findings/summarize.js";
import {
  type ChangeSet,
  type ChangedFile,
  changeSetFromMap,
} from "#src/core/git/change-set.js";
import type { MergeScanRun } from "./merge-scan-run.js";
import type { ScanReport } from "#src/features/reports/index.js";
import type {
  RunScanDependencies,
  RunScanOptions,
} from "./run-scan-options.js";

/** One parent's side of the merge, compared against the shared target tree. */
interface ParentComparison {
  readonly parent: string;
  readonly tree: string;
  readonly changeSet: ChangeSet;
}

/** Keep each parent's rename and line attribution while scheduling the union of affected paths. */
export function comparisonChanges(
  own: ChangeSet,
  all: readonly ChangeSet[],
): ChangeSet {
  const files = new Map<string, ChangedFile>();
  for (const changes of all)
    for (const file of changes.files.values()) {
      const selected = own.files.get(file.path);
      files.set(
        file.path,
        selected ?? {
          path: file.path,
          status: file.status === "deleted" ? "deleted" : "modified",
          addedRanges: [],
        },
      );
    }
  return changeSetFromMap(files);
}

/** Scan dependencies that read one parent and the shared target tree. */
function parentDependencies(
  run: MergeScanRun,
  { parent, tree, changeSet }: ParentComparison,
): RunScanDependencies {
  const { dependencies } = run;
  return {
    ...dependencies,
    // All parent scans already use the one immutable target tree below.
    captureIndexComparison: async () => ({
      baselineCommit: parent,
      // Working-tree contents live outside the repository's object store.
      bind: (client) =>
        run.selected?.objectEnvironment === undefined
          ? client
          : client.withEnvironment(run.selected.objectEnvironment),
      cleanup: async () => {},
    }),
    loadIndexConfig: (root, client, configPath, signal) =>
      dependencies.loadCommitConfig({
        repositoryRoot: root,
        git: client,
        targetCommit: tree,
        explicitConfigPath: configPath,
        signal,
      }),
    discoverIndexChangeSet: async () => changeSet,
    readIndexChangeSet: async () => changeSet,
    addIndexLineRanges: async () => changeSet,
    buildIndexSnapshots: async (root, client, signal) => {
      if (
        run.sharedTarget !== undefined &&
        dependencies.buildMergeBaseline !== undefined
      ) {
        const pair = await dependencies.buildMergeBaseline(
          root,
          client,
          { baselineRef: parent, target: run.sharedTarget },
          signal,
        );
        return run.borrowTarget(pair, () => pair.cleanup());
      }
      const pair = await dependencies.buildCommitSnapshots(
        root,
        client,
        { baselineCommit: parent, targetCommit: tree },
        signal,
      );
      if (dependencies.buildMergeBaseline === undefined)
        return { ...pair, targetRef: "index" };
      run.sharedTarget = { ...pair, targetRef: "index" };
      return run.borrowTarget(run.sharedTarget, async () => {});
    },
    async inspectRepository(root, options) {
      if (root !== run.sharedTarget?.targetDir)
        return dependencies.inspectRepository(root, options);
      return (run.targetInspection ??= await dependencies.inspectRepository(
        root,
        options,
      ));
    },
  };
}

/** Scan options for one parent, reporting its checks as provisional. */
export function parentScanOptions(
  run: MergeScanRun,
  comparison: ParentComparison,
): RunScanOptions {
  const { options } = run;
  const {
    merge: _merge,
    mergeEnvironment: _environment,
    ...pairOptions
  } = options;
  return {
    ...pairOptions,
    dependencies: parentDependencies(run, comparison),
    onEvent(event) {
      if (event.type === "check-completed") {
        const { checkId, target, timestamp } = event;
        options.onEvent?.({
          type: "parent-check-settled",
          status: checkProgressStatus(event.result),
          checkId,
          target,
          timestamp,
        });
      } else options.onEvent?.(event);
    },
  };
}

export function announceParent(
  { options, dependencies }: MergeScanRun,
  index: number,
  total: number,
): void {
  try {
    options.onEvent?.({
      type: "merge-parent",
      checkId: "zedbee",
      target: ".",
      timestamp: dependencies.clock(),
      parent: index + 1,
      total,
    });
  } catch {
    // Display observers cannot interrupt merge analysis.
  }
}

export function snapshotCleanupFailed(report: ScanReport): boolean {
  return report.checks.some(
    (check) => check.error?.code === "SNAPSHOT_CLEANUP_FAILED",
  );
}

/** The merge outcome when one parent scan could not clean up its snapshots. */
export function cleanupFailureReport(
  report: ScanReport,
  parents: readonly string[],
): ScanReport {
  // Parent findings stay provisional until every comparison has settled.
  const checks = report.checks.filter(({ status }) => status === "incomplete");
  return {
    ...report,
    baseline: parents[0]!,
    exitCode: 2,
    outcome: "incomplete",
    mergeParents: parents,
    checks,
    summary: summarizeChecks(checks),
  };
}
