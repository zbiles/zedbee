import type { FilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import type { PathExclusion } from "../../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import type { GitClient } from "../../../../core/git/client.js";
import type { AnalysisSessionDependencies } from "./dependencies.js";
import type { BaseComparison, SessionRun } from "./session-run.js";

export function appliedPathExclusionsForConfig(
  changeSet: ChangeSet,
  policyForFile: FilePolicyResolver,
): readonly PathExclusion[] {
  const seen = new Set<string>();
  const matches: PathExclusion[] = [];
  if (policyForFile.pathExclusionsForPath === undefined) {
    return matches;
  }

  for (const file of changeSet.files.values()) {
    const pathsToCheck: [string, "target" | "baseline"][] = [
      [file.path, "target"],
      ...(file.previousPath === undefined || file.status !== "renamed"
        ? []
        : [[file.previousPath, "baseline"] as [string, "baseline"]]),
    ];
    for (const [path, side] of pathsToCheck) {
      for (const exclusion of policyForFile.pathExclusionsForPath(path, side)) {
        const signature = JSON.stringify(exclusion);
        if (seen.has(signature)) continue;
        seen.add(signature);
        matches.push(exclusion);
      }
    }
  }

  return Object.freeze(matches);
}

export function usesSplitChangeDiscovery(
  dependencies: AnalysisSessionDependencies,
  baseComparison: BaseComparison | undefined,
): boolean {
  return baseComparison === undefined
    ? dependencies.discoverIndexChangeSet !== undefined &&
        dependencies.addIndexLineRanges !== undefined
    : dependencies.discoverCommitChangeSet !== undefined &&
        dependencies.addCommitLineRanges !== undefined;
}

export function readSessionChangeSet(
  run: SessionRun,
  git: GitClient,
  baseComparison: BaseComparison | undefined,
  split: boolean,
): Promise<ChangeSet> {
  const { options, dependencies } = run;
  if (baseComparison === undefined) {
    return split
      ? dependencies.discoverIndexChangeSet!(git, options.signal)
      : dependencies.readIndexChangeSet(git, options.signal);
  }
  return split
    ? dependencies.discoverCommitChangeSet!(
        git,
        baseComparison.baselineCommit,
        baseComparison.targetCommit,
        options.signal,
      )
    : dependencies.readCommitChangeSet(
        git,
        baseComparison.baselineCommit,
        baseComparison.targetCommit,
        options.signal,
      );
}
