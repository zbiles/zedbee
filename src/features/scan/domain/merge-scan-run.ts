import { defined } from "#src/shared/defined.js";
import { MergeComparisonError } from "../data/comparison/merge.js";
import {
  SelectedIndexCleanupError,
  type SelectedIndexComparison,
} from "#src/core/git/comparison/selected.js";
import type { ScanFailureInput } from "#src/core/git/snapshot/cleanup-failure.js";
import type { SnapshotPair } from "#src/core/git/snapshot/pair.js";
import { phaseFailure } from "#src/features/analysis/index.js";
import {
  createIncompleteReport,
  withUnreportableCleanupFailure,
} from "./incomplete-report.js";
import {
  PRECONFIGURATION_PRESENTATION_POLICY,
  type ScanReport,
} from "#src/features/reports/index.js";
import { indexSourceIdentity } from "#src/features/analysis/index.js";
import type {
  RunScanDependencies,
  RunScanOptions,
} from "./run-scan-options.js";

/** State of one merge scan: its inputs, their cleanup and its outcome. */
export class MergeScanRun {
  readonly startedAt: string;
  private readonly started: number;
  parents: readonly string[] | undefined;
  selected: SelectedIndexComparison | undefined;
  completed: ScanReport | undefined;
  sharedTarget: SnapshotPair | undefined;
  targetInspection:
    Awaited<ReturnType<RunScanDependencies["inspectRepository"]>> | undefined;
  private primaryError: unknown;
  private cleanupFailed = false;
  private targetMayBeInUse = false;

  constructor(
    readonly options: RunScanOptions,
    readonly dependencies: RunScanDependencies,
  ) {
    this.startedAt = dependencies.now().toISOString();
    this.started = dependencies.clock();
  }

  elapsedMs(): number {
    return Math.max(0, this.dependencies.clock() - this.started);
  }

  /** Lend out a pair that reads the shared target, until its own cleanup. */
  borrowTarget(pair: SnapshotPair, cleanup: () => Promise<void>): SnapshotPair {
    this.targetMayBeInUse = true;
    const settle = () => {
      this.targetMayBeInUse = false;
    };
    return {
      ...pair,
      async cleanup() {
        // The pair calls this only after its analyzer session settles.
        settle();
        await cleanup();
      },
    };
  }

  /** Record the primary failure. An aborted scan rethrows it unreported. */
  fail(error: unknown): ScanReport {
    if (error instanceof SelectedIndexCleanupError) {
      this.cleanupFailed = true;
      error = error.originalError;
    }
    this.primaryError = error;
    if (this.options.signal?.aborted) throw error;
    this.completed = this.failureReport(error);
    return this.completed;
  }

  /**
   * Release the shared target, then the selected index. Returns the report that
   * replaces the scan's own result when any cleanup failed.
   */
  async release(): Promise<ScanReport | undefined> {
    if (!this.targetMayBeInUse) {
      try {
        await this.sharedTarget?.cleanup();
      } catch {
        this.cleanupFailed = true;
      }
    }
    try {
      await this.selected?.cleanup();
    } catch {
      this.cleanupFailed = true;
    }
    if (!this.cleanupFailed) return undefined;
    const { signal } = this.options;
    if (signal?.aborted)
      throw new SelectedIndexCleanupError(this.primaryError ?? signal.reason);
    return withUnreportableCleanupFailure(
      this.completed ??
        this.failureReport(new Error("Selected input cleanup failed")),
      this.elapsedMs(),
    );
  }

  /** Blames the merge only once there is one, and nothing else explains it. */
  private failureInput(error: unknown): ScanFailureInput {
    const isMergeError = error instanceof MergeComparisonError;
    if (!isMergeError) {
      const failure = phaseFailure(
        error,
        "change-discovery",
        this.options.workingTree ? "worktree" : "index",
      );
      const mergeExpected =
        this.parents !== undefined || this.options.merge === "required";
      if (!mergeExpected || failure.code !== "CHANGE_DISCOVERY_FAILED")
        return failure;
    }
    return {
      code: isMergeError ? error.code : "MERGE_COMPARISON_FAILED",
      message: isMergeError
        ? error.message
        : "Zedbee could not compare the staged merge against its parents.",
      remediation:
        "Resolve merge conflicts, verify the parent commits are available locally, and scan again. No merge findings were suppressed.",
    };
  }

  private failureReport(error: unknown): ScanReport {
    return {
      ...createIncompleteReport(
        {
          repositoryRoot: this.options.repositoryRoot,
          source: indexSourceIdentity(
            this.options.workingTree,
            this.parents?.[0] ?? null,
          ),
          changedFileCount: null,
          startedAt: this.startedAt,
          durationMs: this.elapsedMs(),
          configuredPathExclusions: [],
          appliedPathExclusions: [],
          networkDisclosures: [],
          presentationPolicy: PRECONFIGURATION_PRESENTATION_POLICY,
        },
        this.failureInput(error),
      ),
      ...defined({ mergeParents: this.parents }),
    };
  }
}
