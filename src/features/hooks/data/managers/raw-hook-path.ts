import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { UNSAFE_HOOK_TARGET } from "#src/features/hooks/contract/hook-paths.js";
import { lstat, realpath } from "node:fs/promises";
import { ifPresent, lstatIfPresent } from "#src/shared/path-errors.js";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { GitClient } from "#src/core/git/client.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";

export async function resolveRawGitHookPath(
  root: string,
  hookName: ScanHookName,
  requireRegularCommonDirectory: boolean,
): Promise<string> {
  const unsafe = () => new HookInstallationError(UNSAFE_HOOK_TARGET);
  if (hookName !== "pre-commit" && hookName !== "pre-merge-commit")
    throw unsafe();
  const git = new GitClient(root);
  const [hookOutput, commonOutput] = await Promise.all([
    git.run(["rev-parse", "--git-path", `hooks/${hookName}`]),
    git.run(["rev-parse", "--git-common-dir"]),
  ]);
  const hook = isAbsolute(hookOutput.stdout)
    ? resolve(hookOutput.stdout)
    : resolve(root, hookOutput.stdout);
  const common = isAbsolute(commonOutput.stdout)
    ? resolve(commonOutput.stdout)
    : resolve(root, commonOutput.stdout);
  if (requireRegularCommonDirectory) {
    const commonState = await lstat(common);
    if (commonState.isSymbolicLink() || !commonState.isDirectory())
      throw unsafe();
  }
  const canonicalCommon = await realpath(common);
  const hooksDirectory = resolve(canonicalCommon, "hooks");
  // Some Git templates leave this folder out; setup then creates it.
  const hooksState = await lstatIfPresent(hooksDirectory);
  if (hooksState?.isSymbolicLink() || hooksState?.isDirectory() === false) {
    throw unsafe();
  }
  const directory = dirname(hook);
  const canonicalDirectory = await ifPresent(realpath(directory));
  // A missing folder is setup's to create only when it is Git's own.
  if (canonicalDirectory === undefined && hooksState !== undefined)
    throw unsafe();
  const canonicalHook =
    canonicalDirectory === undefined
      ? resolve(
          await realpath(dirname(directory)),
          basename(directory),
          basename(hook),
        )
      : resolve(canonicalDirectory, basename(hook));
  if (canonicalHook !== resolve(hooksDirectory, hookName)) {
    throw unsafe();
  }
  return canonicalHook;
}
