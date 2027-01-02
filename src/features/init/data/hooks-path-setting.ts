import { InitRefusalError } from "../contract/refusal.js";
import { GitClient } from "#src/core/git/client.js";
import { HOOKS_PATH_SETTING } from "#src/features/hooks/index.js";

/** Points this checkout at another hooks folder and returns how to undo it. */
export async function replaceHooksPath(
  root: string,
  hooksPath: string,
  signal: AbortSignal | undefined,
): Promise<() => Promise<unknown>> {
  const git = new GitClient(root);
  const previous = await git.tryRun([
    "config",
    "--local",
    "--get",
    HOOKS_PATH_SETTING,
  ]);
  if (previous.exitCode !== 0 && previous.exitCode !== 1)
    throw new InitRefusalError(
      "Git could not read core.hooksPath. Run git config --get core.hooksPath to see why.",
    );
  signal?.throwIfAborted();
  const changed = await git.tryRun([
    "config",
    "--local",
    HOOKS_PATH_SETTING,
    hooksPath,
  ]);
  if (changed.exitCode !== 0)
    throw new InitRefusalError(
      `Git could not change core.hooksPath. If no other Git command is running, look for a leftover config.lock in the Git folder.`,
    );
  return () =>
    git.run(
      previous.exitCode === 1
        ? ["config", "--local", "--unset", HOOKS_PATH_SETTING]
        : ["config", "--local", HOOKS_PATH_SETTING, previous.stdout],
    );
}
