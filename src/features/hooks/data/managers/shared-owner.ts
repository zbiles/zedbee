import { GitClient } from "../../../../core/git/client.js";
import { isFileNotFound } from "../../../../shared/path-errors.js";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { hooksPathValue } from "../git-hook-state.js";

/** Resolve the main checkout only for a Git-linked worktree. */
export async function sharedHookOwner(
  root: string,
  gitDirs: string,
): Promise<{ common: string; sharedOwner: string | undefined }> {
  const [commonPath, checkoutGitPath] = gitDirs.split(/\r?\n/u);
  const common = await realpath(resolve(root, commonPath!));
  const mainCheckout = dirname(common);
  const sharedOwner =
    basename(common) === ".git" &&
    mainCheckout !== root &&
    dirname(await realpath(resolve(root, checkoutGitPath!))) ===
      join(common, "worktrees")
      ? mainCheckout
      : undefined;
  return { common, sharedOwner };
}

/** The main checkout whose Husky hooks Git runs for this linked worktree. */
export async function sharedHuskyOwner(
  root: string,
): Promise<string | undefined> {
  const git = new GitClient(root);
  const configured = await hooksPathValue(root);
  if (configured === null || !isAbsolute(configured)) return undefined;
  const dirs = await git.run([
    "rev-parse",
    "--git-common-dir",
    "--absolute-git-dir",
  ]);
  const { sharedOwner: owner } = await sharedHookOwner(root, dirs.stdout);
  if (owner === undefined) return undefined;
  const configuredOwner = await realpath(dirname(dirname(configured)));
  for (const path of [join(owner, ".husky"), join(owner, ".husky", "_")]) {
    try {
      const state = await lstat(path);
      if (!state.isDirectory() || state.isSymbolicLink()) return undefined;
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }
  }
  return basename(configured) === "_" &&
    basename(dirname(configured)) === ".husky" &&
    configuredOwner === owner
    ? owner
    : undefined;
}
