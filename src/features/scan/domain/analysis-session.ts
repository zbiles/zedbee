import { defined } from "../../../shared/defined.js";
import type { ScanPhase } from "../../../checks/dispatch/events.js";
import { withAnalyzerExecutionSession } from "../../../checks/runner/session.js";
import type { ActiveScanPhase } from "./analysis-failure.js";
import { announceScanPhase } from "./progress.js";
import {
  failedCompletion,
  releaseSessionResources,
} from "./session/cleanup.js";
import { DEFAULT_ANALYSIS_SESSION_DEPENDENCIES } from "./session/dependencies.js";
import { prepareSession } from "./session/prepare.js";
import { type SessionRun, initialSessionState } from "./session/session-run.js";
import type {
  AnalysisSession,
  AnalysisSessionOptions,
  AnalysisSessionOutcome,
  AnalysisSessionState,
} from "./session/types.js";

type SessionCompletion<T> =
  { completed: true; value: T } | { completed: false; error: unknown };

/** A fresh, callback-scoped analysis. Workers settle before this owner removes snapshots. */
export async function withAnalysisSession<T>(
  options: AnalysisSessionOptions,
  consume: (
    session: AnalysisSession,
    state: AnalysisSessionState,
  ) => Promise<T>,
): Promise<AnalysisSessionOutcome<T>> {
  const dependencies =
    options.dependencies ?? DEFAULT_ANALYSIS_SESSION_DEPENDENCIES;
  const signal = options.signal ?? new AbortController().signal;
  const state = initialSessionState(options);
  const announcePhase = (phase: ScanPhase) => {
    announceScanPhase(options.onEvent, phase, () => dependencies.clock());
  };
  const run: SessionRun = {
    options,
    dependencies,
    signal,
    state,
    resources: {
      snapshots: undefined,
      selectedComparison: options.selectedComparison,
      executor: undefined,
      execution: undefined,
      executionCleanupProved: true,
      cleanupFailure: undefined,
    },
    announcePhase,
    enterPhase: (phase: ActiveScanPhase) => {
      state.phase = phase;
      announcePhase(phase);
    },
  };
  let completion: SessionCompletion<T>;
  try {
    const session = await prepareSession(run);
    if (session.kind === "analyzed") run.enterPhase("policy-evaluation");
    const execution = run.resources.execution;
    completion = {
      completed: true,
      value: await (execution === undefined
        ? consume(session, state)
        : withAnalyzerExecutionSession(execution, () =>
            consume(session, state),
          )),
    };
  } catch (error) {
    completion = failedCompletion(run.resources, error);
  }
  await releaseSessionResources(run);
  if (completion.completed && signal.aborted) {
    completion = { completed: false, error: signal.reason };
  }
  const { cleanupFailure } = run.resources;
  return {
    ...completion,
    state,
    ...defined({ cleanupFailure }),
  };
}
