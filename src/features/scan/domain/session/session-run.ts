import type {
  AnalyzerExecutionSession,
  AnalyzerExecutor,
} from "../../../../checks/runner/executor-types.js";
import { defined } from "../../../../shared/defined.js";
import type { ScanPhase } from "../../../../checks/dispatch/events.js";
import { safeRequestedBase } from "../../../../core/git/comparison/base-ref.js";
import type { resolveBaseComparison } from "../../../../core/git/comparison/base.js";
import type { SelectedIndexComparison } from "../../../../core/git/comparison/selected.js";
import type { SnapshotPair } from "../../../../core/git/snapshot/pair.js";
import type { ActiveScanPhase } from "../analysis-failure.js";
import { indexSourceIdentity } from "../../../reports/index.js";
import type { AnalysisSessionDependencies } from "./dependencies.js";
import type {
  AnalysisCleanupFailure,
  AnalysisSessionOptions,
  AnalysisSessionState,
} from "./types.js";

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
