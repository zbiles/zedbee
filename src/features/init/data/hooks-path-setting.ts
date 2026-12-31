import { GitClient } from "../../../core/git/client.js";
import { HOOKS_PATH_SETTING } from "../../hooks/index.js";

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
    throw new Error("Could not inspect local Git hook configuration.");
  signal?.throwIfAborted();
  await git.run(["config", "--local", HOOKS_PATH_SETTING, hooksPath]);
  return () =>
    git.run(
      previous.exitCode === 1
        ? ["config", "--local", "--unset", HOOKS_PATH_SETTING]
        : ["config", "--local", HOOKS_PATH_SETTING, previous.stdout],
    );
}
