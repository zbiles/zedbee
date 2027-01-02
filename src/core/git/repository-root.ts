import { GitClient } from "./client.js";
import { GitCommandError } from "./errors.js";

/** Git found no repository it is willing to use at the starting folder. */
export class RepositoryNotFoundError extends GitCommandError {}

export const REPOSITORY_NOT_FOUND =
  "Git could not open a repository here. Run this command inside one, or run git status to see why Git refuses this folder.\n";

const GIT_FATAL_EXIT = 128;

/** The top-level folder of the checkout containing `cwd`, as Git reports it. */
export async function resolveGitRepositoryRoot(cwd: string): Promise<string> {
  try {
    return (await new GitClient(cwd).run(["rev-parse", "--show-toplevel"]))
      .stdout;
  } catch (error) {
    if (error instanceof GitCommandError && error.exitCode === GIT_FATAL_EXIT)
      throw new RepositoryNotFoundError(
        error.code,
        error.message,
        error.exitCode,
      );
    throw error;
  }
}
