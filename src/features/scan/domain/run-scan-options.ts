import type { ReportingSurface } from "../../../shared/command/output-format.js";
import {
  type ObservationCache,
  ObservationCacheStore,
} from "../../../checks/cache/store.js";
import type { CheckExecutionResult } from "../../../checks/contract/adapter.js";
import type { ScanEvent } from "../../../checks/dispatch/events.js";
import type { AnalyzerExecutor } from "../../../checks/runner/executor-types.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type { ConfigurationSummary } from "../../../core/configuration/summary.js";
import { captureWorkingTreeComparison } from "../../../core/git/comparison/working-tree.js";
import type { ScanPerformanceSummary } from "../../../core/performance/scan-performance.js";
import { UserDirectories } from "../../../shared/settings/directories.js";
import { type PolicyDecision, evaluatePolicy } from "./policy.js";
import type { SourceExcerptOverride } from "../../reports/index.js";
import {
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
} from "./session/dependencies.js";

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
