import { isBelowPath } from "../../../../shared/repository-path.js";
import {
  HOOKS_PATH_SETTING,
  UNSAFE_HOOK_TARGET,
} from "../../contract/hook-paths.js";
import { isFileNotFound } from "../../../../shared/path-errors.js";
import { lstat, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { GitClient } from "../../../../core/git/client.js";
import type { ScanHookName } from "../../contract/scan-hook-names.js";

function unsafeHookTarget(): Error {
  return new Error(UNSAFE_HOOK_TARGET);
}

async function assertRegularDirectories(
  root: string,
  fromRoot: string,
): Promise<void> {
  let ancestor = root;
  for (const part of fromRoot.split(sep)) {
    ancestor = join(ancestor, part);
    try {
      const state = await lstat(ancestor);
      if (state.isSymbolicLink() || !state.isDirectory())
        throw unsafeHookTarget();
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }
  }
}

/** The hook inside a repository-owned `core.hooksPath`, when one replaces Git's own. */
export async function customGitHookPath(
  root: string,
  hookName: ScanHookName = "pre-commit",
): Promise<string | undefined> {
  if (hookName !== "pre-commit" && hookName !== "pre-merge-commit")
    throw unsafeHookTarget();
  const git = new GitClient(root);
  // `--type=path` expands `~` the way Git does when it runs the hook.
  const configured = await git.run(
    ["config", "--type=path", "--get", HOOKS_PATH_SETTING],
    { reject: false },
  );
  if (configured.exitCode !== 0 || configured.stdout === "") return undefined;
  const canonicalRoot = await realpath(root);
  const directory = resolve(canonicalRoot, configured.stdout);
  const { stdout: common } = await git.run(["rev-parse", "--git-common-dir"]);
  // Naming Git's own hooks folder is the same as leaving the setting out.
  if (directory === join(await realpath(resolve(root, common)), "hooks"))
    return undefined;
  const fromRoot = relative(canonicalRoot, directory);
  if (
    !isBelowPath(canonicalRoot, directory) ||
    fromRoot.split(sep).includes(".git")
  ) {
    throw unsafeHookTarget();
  }
  await assertRegularDirectories(canonicalRoot, fromRoot);
  return join(directory, hookName);
}
