import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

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
