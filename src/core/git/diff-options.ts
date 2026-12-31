import { defined } from "../../shared/defined.js";
import type { GitClient } from "./client.js";

/** The two commits a base comparison is made between. */
export interface CommitRange {
  readonly baselineCommit: string;
  readonly targetCommit: string;
}

const COMMON_DIFF_OPTIONS = [
  "--no-relative",
  "--ignore-submodules=none",
  "--submodule=short",
  "--unified=0",
  "--inter-hunk-context=0",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
] as const;

const PATCH_ALGORITHM = [
  "--diff-algorithm=myers",
  "--indent-heuristic",
] as const;

export const COMMIT_DIFF_OPTIONS = [
  ...COMMON_DIFF_OPTIONS,
  "--text",
  ...PATCH_ALGORITHM,
  "--find-renames=50%",
  "-l0",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export const STAGED_DIFF_OPTIONS = [
  ...COMMON_DIFF_OPTIONS,
  ...PATCH_ALGORITHM,
  "--find-renames",
  "-l0",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export const NAME_STATUS_DIFF_OPTIONS = [
  "--name-status",
  "-z",
  "--no-relative",
  "--ignore-submodules=none",
  "--submodule=short",
  "--no-ext-diff",
  "--no-textconv",
] as const;

/** `git diff` of the index, against the captured base when one is bound. */
export function stagedDiffCommand(git: GitClient): readonly string[] {
  return [
    "diff",
    "--cached",
    ...(git.selectedComparison === undefined
      ? []
      : [git.selectedComparison.diffBase]),
  ];
}

/** Attributes come from the target commit, never from the working tree. */
export function commitDiffRunOptions(
  targetCommit: string,
  signal: AbortSignal | undefined,
) {
  return {
    env: { GIT_ATTR_SOURCE: targetCommit },
    ...defined({ signal }),
  };
}
