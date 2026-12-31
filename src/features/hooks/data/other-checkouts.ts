import { realpath } from "node:fs/promises";
import { GitClient } from "../../../core/git/client.js";
import { HOOK_PATHS } from "../contract/hook-paths.js";
import { SCAN_HOOK_NAMES } from "../contract/scan-hook-names.js";
import { exists, hasHookExecutePermission, hookFileAt } from "./hook-files.js";
import { resolveRawGitHookPath } from "./managers/raw-hook-path.js";

/**
 * Other checkouts of this repository that have no Husky files. Git keeps one
 * hooks setting for all of them, so pointing it at `.husky/_` leaves these
 * without any hook.
 */
export async function checkoutsWithoutHusky(
  root: string,
): Promise<readonly string[]> {
  const { stdout } = await new GitClient(root).run([
    "worktree",
    "list",
    "--porcelain",
  ]);
  const current = await realpath(root);
  const paths = await Promise.all(
    stdout.split(/\r?\n\r?\n/u).map(async (entry) => {
      const listed = /^worktree (.+)$/mu.exec(entry)?.[1];
      if (listed === undefined || /^bare$/mu.test(entry)) return undefined;
      // A checkout whose folder is gone has nothing to lose.
      const path = await realpath(listed).catch(() => undefined);
      if (path === undefined || path === current) return undefined;
      return (await exists(path, HOOK_PATHS.huskyRuntimePreCommit))
        ? undefined
        : path;
    }),
  );
  return paths.filter((path) => path !== undefined);
}

/** Whether using `.husky/_` would stop a hook that another checkout runs now. */
export async function wouldStopHooksElsewhere(root: string): Promise<boolean> {
  const hooks = await Promise.all(
    SCAN_HOOK_NAMES.map(async (name) =>
      hookFileAt(await resolveRawGitHookPath(root, name, false)),
    ),
  );
  return (
    hooks.some(
      (hook) => hook !== undefined && hasHookExecutePermission(hook.mode),
    ) && (await checkoutsWithoutHusky(root)).length > 0
  );
}
