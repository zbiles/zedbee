import type { GitClient } from "../../../core/git/client.js";
import type { SnapshotPair } from "../../../core/git/snapshot/pair.js";
import { settleSnapshotWork } from "../../../core/git/snapshot/work.js";
import { indexSourceIdentity } from "../contract/source-identity.js";
import type { BaseComparison, SessionRun } from "./session-run.js";

export async function buildSessionSnapshots(
  run: SessionRun,
  git: GitClient,
  baseComparison: BaseComparison | undefined,
): Promise<SnapshotPair> {
  const { options, dependencies, resources, state } = run;
  run.enterPhase("snapshot-construction");
  resources.snapshots =
    baseComparison === undefined
      ? await dependencies.buildIndexSnapshots(
          options.repositoryRoot,
          git,
          options.signal,
        )
      : await dependencies.buildCommitSnapshots(
          options.repositoryRoot,
          git,
          {
            baselineCommit: baseComparison.baselineCommit,
            targetCommit: baseComparison.targetCommit,
          },
          options.signal,
        );
  const snapshots = resources.snapshots;
  if (baseComparison === undefined) {
    state.source = indexSourceIdentity(
      options.workingTree,
      snapshots.baselineRef,
    );
  }
  return snapshots;
}

export function inspectSnapshots(run: SessionRun, snapshots: SnapshotPair) {
  const { dependencies, signal, state } = run;
  state.phase = "baseline-inspection";
  run.announcePhase("project-inspection");
  return settleSnapshotWork(
    () =>
      dependencies.inspectRepository(snapshots.baselineDir, {
        repairedRoot: snapshots.targetDir,
      }),
    () =>
      dependencies.inspectRepository(snapshots.targetDir, {
        previousRoot: snapshots.baselineDir,
      }),
    {
      signal,
      onFailure(side) {
        state.phase =
          side === "baseline" ? "baseline-inspection" : "target-inspection";
      },
    },
  );
}
