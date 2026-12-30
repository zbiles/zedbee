import {
  executePreparedCheckDispatch,
  prepareCheckDispatch,
} from "../../../../checks/dispatch/dispatcher.js";
import { withAnalyzerExecutionSession } from "../../../../checks/runner/session.js";
import { type AnalyzeInput, buildDispatchContext } from "./dispatch-context.js";
import { openSessionExecution } from "./execution.js";
import { isPythonTarget, openPythonSession } from "./python.js";
import type { SessionRun } from "./session-run.js";
import { inspectSnapshots } from "./snapshots.js";
import { reportTimingScope } from "./timing-history.js";
import type { AnalysisSession } from "./types.js";

export async function analyzeSession(
  run: SessionRun,
  input: AnalyzeInput,
): Promise<AnalysisSession> {
  const { options, dependencies, signal } = run;
  signal.throwIfAborted();
  const [baselineInspection, targetInspection] = await inspectSnapshots(
    run,
    input.snapshots,
  );
  signal.throwIfAborted();
  const dispatchContext = buildDispatchContext(
    run,
    input,
    baselineInspection,
    targetInspection,
  );
  const dispatchOptions = options.dispatchOptions?.();
  const python = await openPythonSession(run, dispatchContext);
  const adapters = python.adapters.length
    ? [...dependencies.adapters, ...python.adapters]
    : dependencies.adapters;
  try {
    run.state.phase = "dispatch";
    const dispatchOverride = dependencies.dispatch;
    const prepared =
      dispatchOverride === undefined
        ? await prepareCheckDispatch(adapters, dispatchContext, dispatchOptions)
        : undefined;
    if (prepared !== undefined)
      await reportTimingScope(run, input, prepared, targetInspection);
    if (
      prepared === undefined ||
      !prepared.scheduledTargets.every(isPythonTarget)
    )
      await openSessionExecution(run, dispatchContext, prepared);
    run.enterPhase("dispatch");
    const dispatch = () =>
      prepared === undefined
        ? dispatchOverride!(adapters, dispatchContext, dispatchOptions)
        : executePreparedCheckDispatch(prepared);
    const execution = run.resources.execution;
    const executions = await (execution === undefined
      ? dispatch()
      : withAnalyzerExecutionSession(execution, dispatch));
    signal.throwIfAborted();
    return {
      kind: "analyzed",
      config: input.config,
      git: input.git,
      signal,
      changeSet: input.changeSet,
      executions,
      targetInspection,
    };
  } finally {
    await python.cleanup();
  }
}
