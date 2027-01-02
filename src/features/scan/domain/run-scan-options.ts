import type { ReportingSurface } from "#src/shared/command/output-format.js";
import {
  type ObservationCache,
  ObservationCacheStore,
} from "#src/core/checks/cache/store.js";
import type { CheckExecutionResult } from "#src/core/checks/contract/adapter.js";
import type { AnalyzerExecutor } from "#src/features/check-workers/index.js";
import type { ScanEvent } from "#src/features/check-engine/index.js";
import type { ResolvedConfig } from "#src/core/configuration/resolved-config.js";
import type { ConfigurationSummary } from "./configuration-summary.js";
import { captureWorkingTreeComparison } from "#src/features/analysis/index.js";
import type { ScanPerformanceSummary } from "#src/core/performance/scan-performance.js";
import { UserDirectories } from "#src/shared/settings/directories.js";
import {
  type PolicyDecision,
  evaluatePolicy,
} from "#src/features/analysis/index.js";
import type { SourceExcerptOverride } from "./report/reporting-options.js";
import {
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
} from "#src/features/analysis/index.js";

export interface RunScanDependencies extends AnalysisSessionDependencies {
  evaluate(
    results: readonly CheckExecutionResult[],
    config: ResolvedConfig,
  ): PolicyDecision;
  now(): Date;
  createObservationCache?(): ObservationCache;
}

export interface RunScanOptions {
  /** Compare an in-progress merge against every parent; required is used by the merge hook. */
  merge?: "auto" | "required";
  mergeEnvironment?: Readonly<Record<string, string | undefined>>;
  /** Experimental: each scan owns a fresh session, never the supplied executor. */
  executor?: AnalyzerExecutor;
  repositoryRoot: string;
  /** Scan all current edits, staged or not, leaving the Git index unchanged. */
  workingTree?: boolean;
  baseRef?: string;
  configPath?: string;
  reportingSurface?: ReportingSurface;
  sourceExcerpts?: SourceExcerptOverride;
  diagnosticMessages?: "contextual" | "source-free";
  timeout?: string;
  noTimeout?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ScanEvent) => void;
  onTimingScope?: (scope: string, maxAge: string) => Promise<void>;
  showColdScanReference?: boolean;
  onPerformanceSummary?: (summary: ScanPerformanceSummary) => void;
  /** Observe the actual resolved index/target-commit policy without receiving settings. */
  onConfigurationSummary?: (summary: ConfigurationSummary) => void;
  dependencies?: RunScanDependencies;
  cache?: ObservationCache | false;
  /** Invocation-only consent for project Prettier execution. */
  projectPrettierTrust?: boolean;
}

const DEFAULT_DEPENDENCIES: RunScanDependencies = {
  ...DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
  evaluate: evaluatePolicy,
  now: () => new Date(),
  createObservationCache: () =>
    new ObservationCacheStore({ root: new UserDirectories().observationCache }),
};

export function scanDependencies(
  options: RunScanOptions,
  topLevel: boolean,
): RunScanDependencies {
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES;
  if (options.workingTree !== true) return dependencies;
  if (options.baseRef !== undefined || options.merge === "required")
    throw new TypeError(
      "A working-tree scan cannot be combined with baseRef or a required merge.",
    );
  // A merge's per-parent scans already share the captured working tree.
  return topLevel
    ? { ...dependencies, captureIndexComparison: captureWorkingTreeComparison }
    : dependencies;
}
