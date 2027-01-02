import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { isBelowPath } from "#src/shared/repository-path.js";
import {
  HOOKS_PATH_SETTING,
  UNSAFE_HOOK_TARGET,
} from "#src/features/hooks/contract/hook-paths.js";
import { isFileNotFound } from "#src/shared/path-errors.js";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { GitClient } from "#src/core/git/client.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";

function unsafeHookTarget(): Error {
  return new HookInstallationError(UNSAFE_HOOK_TARGET);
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

/**
 * The script to edit for a custom hook. Husky generates the files Git runs in
 * `.husky/_`, and each one runs the project's own script from `.husky`.
 */
export async function customHookScriptPath(
  root: string,
  hookName: ScanHookName,
): Promise<string | undefined> {
  const hook = await customGitHookPath(root, hookName);
  if (hook === undefined) return undefined;
  const directory = dirname(hook);
  const husky = dirname(directory);
  return basename(directory) === "_" && basename(husky) === ".husky"
    ? join(husky, hookName)
    : hook;
}
