import type { FilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import type { ResolvedConfig } from "../../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import type { GitClient } from "../../../../core/git/client.js";
import type { SnapshotPair } from "../../../../core/git/snapshot/pair.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";
import type { SessionRun } from "./session-run.js";

export interface AnalyzeInput {
  readonly git: GitClient;
  readonly config: ResolvedConfig;
  readonly policyForFile: FilePolicyResolver;
  readonly snapshots: SnapshotPair;
  readonly changeSet: ChangeSet;
}

export function buildDispatchContext(
  run: SessionRun,
  input: AnalyzeInput,
  baselineInspection: RepositoryInspection,
  targetInspection: RepositoryInspection,
) {
  const { options, state, signal } = run;
  return {
    ...(state.source.mode === "base" ? { baseComparison: true } : {}),
    ...(options.mergeComparison === true ? { mergeComparison: true } : {}),
    repositoryRoot: options.repositoryRoot,
    changeSet: input.changeSet,
    config: input.config,
    snapshots: input.snapshots,
    baselineInspection,
    targetInspection,
    signal,
    policyForFile: input.policyForFile,
    ...(options.projectPrettierTrust === true
      ? { projectPrettierTrust: true }
      : {}),
  };
}

export type SessionDispatchContext = ReturnType<typeof buildDispatchContext>;
