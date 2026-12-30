import { isFileNotFound } from "../../../shared/path-errors.js";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import type { GitClient } from "../client.js";
import { GitCommandError } from "../errors.js";
import { isGitObjectId } from "./base-ref.js";

export function invalidSelection(): never {
  throw new GitCommandError(
    "GIT_COMMAND_FAILED",
    "Zedbee could not capture a consistent selected index.",
  );
}

/** True only when Git shows that `ref` has neither a loose nor a packed entry. */
async function refIsAbsent(
  git: GitClient,
  ref: string,
  options: { readonly signal?: AbortSignal },
): Promise<boolean> {
  const existence = await git.tryRun(["show-ref", "--exists", ref], options);
  if (existence.exitCode === 2) return true;
  // Older Git lacks --exists. A missing ref must also have no loose ref
  // file and no packed matching ref. Ref lookup warnings are failures.
  if (existence.exitCode !== 129) return false;
  const path = await git.run(["rev-parse", "--git-path", ref], options);
  try {
    await lstat(resolve(git.repositoryRoot, path.stdout));
    return false;
  } catch (error) {
    if (!isFileNotFound(error)) return false;
  }
  const refs = await git.tryRun(
    ["for-each-ref", "--format=%(refname)", ref],
    options,
  );
  return (
    refs.exitCode === 0 &&
    refs.stderr === "" &&
    !refs.stdout.split("\n").includes(ref)
  );
}

/** The commit staged changes are compared with, or null before the first commit. */
export async function resolveIndexBaseline(
  git: GitClient,
  signal?: AbortSignal,
): Promise<string | null> {
  const options = signal ? { signal } : {};
  const result = await git.tryRun(
    ["rev-parse", "--verify", "HEAD^{commit}"],
    options,
  );
  if (result.exitCode === 0)
    return isGitObjectId(result.stdout) ? result.stdout : invalidSelection();
  const symbolic = await git.tryRun(
    ["symbolic-ref", "--quiet", "HEAD"],
    options,
  );
  if (symbolic.exitCode !== 0 || !symbolic.stdout.startsWith("refs/heads/"))
    return invalidSelection();
  return (await refIsAbsent(git, symbolic.stdout, options))
    ? null
    : invalidSelection();
}
