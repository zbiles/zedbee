import type { CheckAdapter } from "../../../../checks/contract/adapter.js";
import { DEFAULT_CHECK_ADAPTERS } from "../../../../checks/contract/descriptors.js";
import type { dispatchChecks } from "../../../../checks/dispatch/dispatcher.js";
import { loadConfigFromCommit } from "../../../../core/configuration/git-config.js";
import { loadConfigFromIndex } from "../../../../core/configuration/git-config.js";
import { GitClient } from "../../../../core/git/client.js";
import { resolveBaseComparison } from "../../../../core/git/comparison/base.js";
import { captureSelectedIndexComparison } from "../../../../core/git/comparison/selected.js";
import {
  addCommitLineRanges,
  addStagedLineRanges,
} from "../../../../core/git/line-ranges.js";
import {
  discoverCommitChangeSet,
  discoverStagedChangeSet,
  readCommitChangeSet,
  readStagedChangeSet,
} from "../../../../core/git/read-change-set.js";
import {
  buildCommitSnapshotPair,
  buildMergeBaselineSnapshot,
  buildSnapshotPair,
} from "../../../../core/git/snapshot/build.js";
import { inspectRepository } from "../../../../core/project/inspect-repository.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";

export interface AnalysisSessionDependencies {
  captureIndexComparison?: typeof captureSelectedIndexComparison;
  resolveBaseComparison: typeof resolveBaseComparison;
  loadIndexConfig: typeof loadConfigFromIndex;
  loadCommitConfig: typeof loadConfigFromCommit;
  createGitClient(
    repositoryRoot: string,
    options?: ConstructorParameters<typeof GitClient>[1],
  ): GitClient;
  readIndexChangeSet: typeof readStagedChangeSet;
  readCommitChangeSet: typeof readCommitChangeSet;
  discoverIndexChangeSet?: typeof discoverStagedChangeSet;
  discoverCommitChangeSet?: typeof discoverCommitChangeSet;
  addIndexLineRanges?: typeof addStagedLineRanges;
  addCommitLineRanges?: typeof addCommitLineRanges;
  buildIndexSnapshots: typeof buildSnapshotPair;
  buildCommitSnapshots: typeof buildCommitSnapshotPair;
  buildMergeBaseline?: typeof buildMergeBaselineSnapshot;
  inspectRepository(snapshotRoot: string): Promise<RepositoryInspection>;
  baselineForEmptyChange(
    git: GitClient,
    signal?: AbortSignal,
  ): Promise<"HEAD" | null>;
  /** Optional single-step dispatcher used by injected consumers. */
  dispatch?: typeof dispatchChecks | undefined;
  adapters: readonly CheckAdapter[];
  clock(): number;
}

export const DEFAULT_ANALYSIS_SESSION_DEPENDENCIES: AnalysisSessionDependencies =
  {
    captureIndexComparison: captureSelectedIndexComparison,
    resolveBaseComparison,
    loadIndexConfig: loadConfigFromIndex,
    loadCommitConfig: loadConfigFromCommit,
    createGitClient: (repositoryRoot, options) =>
      new GitClient(repositoryRoot, options),
    readIndexChangeSet: readStagedChangeSet,
    readCommitChangeSet,
    discoverIndexChangeSet: discoverStagedChangeSet,
    discoverCommitChangeSet,
    addIndexLineRanges: addStagedLineRanges,
    addCommitLineRanges,
    buildIndexSnapshots: buildSnapshotPair,
    buildCommitSnapshots: buildCommitSnapshotPair,
    buildMergeBaseline: buildMergeBaselineSnapshot,
    inspectRepository,
    async baselineForEmptyChange(git, signal) {
      if (git.selectedComparison !== undefined)
        return git.selectedComparison.baselineCommit === null ? null : "HEAD";
      return (
        await git.tryRun(
          ["rev-parse", "--verify", "HEAD"],
          signal === undefined ? {} : { signal },
        )
      ).exitCode === 0
        ? "HEAD"
        : null;
    },
    adapters: DEFAULT_CHECK_ADAPTERS,
    clock: () => performance.now(),
  };
