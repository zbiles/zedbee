import {
  createLocalAnalyzerExecutor,
  analyzerWorkerCount,
} from "#src/features/check-workers/index.js";
import type { PreparedCheckDispatch } from "#src/features/check-engine/index.js";
import { hasUnsupportedName } from "#src/core/project/source-paths.js";
import type { SessionDispatchContext } from "./dispatch-context.js";
import type { SessionRun } from "./session-run.js";
import {
  allSourcePaths,
  entryCaptureInputs,
  fileLocalChecks,
  localSourcePaths,
} from "./source-selection.js";

export async function openSessionExecution(
  run: SessionRun,
  dispatchContext: SessionDispatchContext,
  prepared: PreparedCheckDispatch | undefined,
): Promise<void> {
  const { options, resources } = run;
  run.announcePhase("source-capture");
  options.executor?.prepare?.();
  const executor =
    options.executor ??
    createLocalAnalyzerExecutor({ concurrency: analyzerWorkerCount() });
  resources.executor = executor;
  const localChecks = fileLocalChecks(prepared);
  const entryInputs = await entryCaptureInputs(run, dispatchContext, prepared);
  await options.executor?.ready?.();
  // From here on, workers may be reading the snapshots.
  resources.executionCleanupProved = false;
  resources.execution = await executor.openSession({
    sourceSelections: [
      dispatchContext.baselineInspection,
      dispatchContext.targetInspection,
    ].map((inspection, side) => ({
      snapshotRoot: inspection.snapshotRoot,
      paths: (localChecks === undefined
        ? allSourcePaths(inspection, entryInputs[side] ?? [])
        : localSourcePaths(
            dispatchContext,
            inspection,
            localChecks,
            side === 0 ? "baseline" : "target",
          )
      ).filter((path) => !hasUnsupportedName(path)),
    })),
  });
}
