import { dirname } from "node:path";
import { SelectedIndexCleanupError } from "../../../core/git/comparison/selected.js";
import { removeAbandonedSnapshots } from "../../../core/git/snapshot/abandoned.js";
import { SnapshotConstructionCleanupError } from "../../../core/git/snapshot/construction-error.js";
import { validateReportableSnapshotPath } from "../../../core/git/snapshot/path.js";
import type { SessionResources, SessionRun } from "./session-run.js";
import type { AnalysisCleanupFailure } from "./session.js";

function safeCleanupFailure(path: string | undefined): AnalysisCleanupFailure {
  try {
    return { temporaryPath: validateReportableSnapshotPath(path ?? "") };
  } catch {
    return {};
  }
}

export function failedCompletion(
  resources: SessionResources,
  caught: unknown,
): { completed: false; error: unknown } {
  let error = caught;
  if (error instanceof SelectedIndexCleanupError) {
    resources.cleanupFailure = safeCleanupFailure(undefined);
    error = error.originalError;
  }
  if (error instanceof SnapshotConstructionCleanupError) {
    resources.cleanupFailure = safeCleanupFailure(error.temporaryPath);
    return { completed: false, error: error.constructionError };
  }
  return { completed: false, error };
}

async function closeSessionExecution(
  resources: SessionResources,
  ownsExecutor: boolean,
): Promise<void> {
  try {
    if (resources.execution !== undefined) {
      await resources.execution.close();
      resources.executionCleanupProved = true;
    }
  } catch {
    resources.executionCleanupProved = false;
  }
  if (resources.executor !== undefined && ownsExecutor) {
    try {
      await resources.executor.close();
      // Local executor close also proves cleanup after a failed open.
      if (resources.execution === undefined)
        resources.executionCleanupProved = true;
    } catch {
      resources.executionCleanupProved = false;
    }
  }
}

async function cleanupSessionSnapshots(
  resources: SessionResources,
): Promise<void> {
  const { snapshots } = resources;
  try {
    if (!resources.executionCleanupProved)
      throw new Error("Unproved execution cleanup");
    await snapshots?.cleanup();
  } catch {
    resources.cleanupFailure = safeCleanupFailure(
      snapshots === undefined
        ? undefined
        : dirname(
            resources.executionCleanupProved
              ? snapshots.baselineDir
              : snapshots.targetDir,
          ),
    );
  }
}

export async function releaseSessionResources(run: SessionRun): Promise<void> {
  const { options, resources } = run;
  if (
    resources.execution !== undefined ||
    resources.executor !== undefined ||
    resources.snapshots !== undefined
  ) {
    run.announcePhase("cleanup");
  }
  await closeSessionExecution(resources, options.executor === undefined);
  await cleanupSessionSnapshots(resources);
  if (resources.snapshots !== undefined) await removeAbandonedSnapshots();
  try {
    await resources.selectedComparison?.cleanup();
  } catch {
    resources.cleanupFailure ??= safeCleanupFailure(undefined);
  }
}
