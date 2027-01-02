import type {
  AnalyzerExecutionSession,
  AnalyzerExecutor,
} from "#src/features/check-workers/index.js";
import type { ScanPhase } from "#src/features/check-engine/index.js";
import { defined } from "#src/shared/defined.js";
import { safeRequestedBase } from "#src/core/git/comparison/base-ref.js";
import type { resolveBaseComparison } from "../data/base.js";
import type { SelectedIndexComparison } from "#src/core/git/comparison/selected.js";
import type { SnapshotPair } from "#src/core/git/snapshot/pair.js";
import type { ActiveScanPhase } from "./analysis-failure.js";
import { indexSourceIdentity } from "../contract/source-identity.js";
import type { AnalysisSessionDependencies } from "./dependencies.js";
import type {
  AnalysisCleanupFailure,
  AnalysisSessionOptions,
  AnalysisSessionState,
} from "./session.js";

export type BaseComparison = Awaited<ReturnType<typeof resolveBaseComparison>>;

export interface SessionResources {
  snapshots: SnapshotPair | undefined;
  selectedComparison: SelectedIndexComparison | undefined;
  executor: AnalyzerExecutor | undefined;
  execution: AnalyzerExecutionSession | undefined;
  executionCleanupProved: boolean;
  cleanupFailure: AnalysisCleanupFailure | undefined;
}

export interface SessionRun {
  readonly options: AnalysisSessionOptions;
  readonly dependencies: AnalysisSessionDependencies;
  readonly signal: AbortSignal;
  readonly state: AnalysisSessionState;
  readonly resources: SessionResources;
  readonly announcePhase: (phase: ScanPhase) => void;
  readonly enterPhase: (phase: ActiveScanPhase) => void;
}

export function initialSessionState(
  options: AnalysisSessionOptions,
): AnalysisSessionState {
  const requestedBase = safeRequestedBase(options.baseRef);
  return {
    phase: "configuration",
    source:
      options.baseRef === undefined
        ? indexSourceIdentity(options.workingTree, null)
        : {
            mode: "base",
            baseline: null,
            target: null,
            ...defined({ requestedBase }),
          },
    changedFileCount: null,
    configuredPathExclusions: [],
    appliedPathExclusions: [],
  };
}
