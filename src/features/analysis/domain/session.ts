import type { CheckExecutionResult } from "../../../core/checks/contract/adapter.js";
import type { AnalyzerExecutor } from "../../check-workers/index.js";
import type { ScanFailureInput } from "../../../core/git/snapshot/cleanup-failure.js";
import type { DispatchOptions, ScanEvent } from "../../check-engine/index.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import type { GitClient } from "../../../core/git/client.js";
import type { SelectedIndexComparison } from "../../../core/git/comparison/selected.js";
import type { ValidatedSnapshotPath } from "../../../core/git/snapshot/path.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import type { ActiveScanPhase } from "./analysis-failure.js";
import type { ChangeSummary } from "../../reports/index.js";
import type { ScanSourceIdentity } from "../contract/source-identity.js";
import type { AnalysisSessionDependencies } from "./dependencies.js";

export interface AnalysisSessionState {
  phase: ActiveScanPhase;
  source: ScanSourceIdentity;
  changedFileCount: number | null;
  changeSummary?: ChangeSummary;
  changedPaths?: readonly string[];
  partlyStagedPaths?: readonly string[];
  pythonCoverageNotice?: { readonly fileCount: number };
  configuredPathExclusions: readonly PathExclusion[];
  appliedPathExclusions: readonly PathExclusion[];
}

export interface PreparedSource {
  readonly config: ResolvedConfig;
  readonly git: GitClient;
  readonly signal: AbortSignal;
  readonly changeSet: ChangeSet;
}

export type AnalysisSession =
  | (PreparedSource & { readonly kind: "empty" })
  | (PreparedSource & {
      readonly kind: "unsupported";
      readonly failures: readonly ScanFailureInput[];
    })
  | (PreparedSource & {
      readonly kind: "analyzed";
      readonly executions: readonly CheckExecutionResult[];
      readonly targetInspection: RepositoryInspection;
      /** Changed files that could not be read and were left out. */
      readonly failures?: readonly ScanFailureInput[];
    });

export interface AnalysisSessionOptions {
  mergeComparison?: boolean;
  diagnosticMessages?: "contextual" | "source-free";
  /** Internal transfer from merge preflight; this session owns its cleanup. */
  selectedComparison?: SelectedIndexComparison;
  executor?: AnalyzerExecutor;
  repositoryRoot: string;
  /** The captured index holds working-tree changes; affects labels only. */
  workingTree?: boolean;
  baseRef?: string;
  configPath?: string;
  timeout?: string;
  noTimeout?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ScanEvent) => void;
  onTimingScope?: (scope: string, maxAge: string) => Promise<void>;
  showColdScanReference?: boolean;
  onConfiguration?: (config: ResolvedConfig) => void;
  /** Fix previews have no public baseline and preserve their empty-index fast path. */
  resolveEmptyBaseline?: boolean;
  preflightCheckIds?: readonly CheckId[];
  /** Invocation-only consent for project Prettier; never tracked configuration. */
  projectPrettierTrust?: boolean;
  dependencies?: AnalysisSessionDependencies;
  dispatchOptions?: () => DispatchOptions;
}

export interface AnalysisCleanupFailure {
  readonly temporaryPath?: ValidatedSnapshotPath;
}

export type AnalysisSessionOutcome<T> = {
  readonly state: AnalysisSessionState;
  readonly cleanupFailure?: AnalysisCleanupFailure;
} & (
  | { readonly completed: true; readonly value: T }
  | { readonly completed: false; readonly error: unknown }
);
