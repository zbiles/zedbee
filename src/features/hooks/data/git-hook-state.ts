import { HookInstallationError } from "../contract/installation-error.js";
import { resolve } from "node:path";
import { GitClient } from "../../../core/git/client.js";
import { HOOK_PATHS, HOOKS_PATH_SETTING } from "../contract/hook-paths.js";
import {
  SCAN_HOOK_NAMES,
  type ScanHookName,
} from "../contract/scan-hook-names.js";

/** Staged Husky runtime files, each with the file mode Git recorded for it. */
export async function trackedRuntimeEntries(
  root: string,
): Promise<ReadonlyMap<string, string>> {
  const { stdout } = await new GitClient(root).run(
    ["ls-files", "--stage", "--", HOOK_PATHS.huskyRuntime],
    { reject: false },
  );
  return new Map(
    stdout.split("\n").flatMap((line) => {
      const match = /^(\d+) [^ ]+ 0\t(.+)$/u.exec(line);
      return match === null ? [] : [[match[2]!, match[1]!] as const];
    }),
  );
}

/** Where Git looks for one hook, after any configured hooks path. */
export async function gitHookPath(
  root: string,
  name: ScanHookName,
): Promise<string> {
  const { stdout } = await new GitClient(root).run([
    "rev-parse",
    "--git-path",
    `hooks/${name}`,
  ]);
  return resolve(root, stdout);
}

/** Every scan hook's path, and the raw Git directories that own them. */
export async function gitHookLocations(
  root: string,
): Promise<{ readonly gitDirs: string; readonly paths: readonly string[] }> {
  const [gitDirs, ...paths] = await Promise.all([
    new GitClient(root).run([
      "rev-parse",
      "--git-common-dir",
      "--absolute-git-dir",
    ]),
    ...SCAN_HOOK_NAMES.map((name) => gitHookPath(root, name)),
  ]);
  return { gitDirs: gitDirs.stdout, paths };
}

function readHooksPath(root: string) {
  return new GitClient(root).run(["config", "--get", HOOKS_PATH_SETTING], {
    reject: false,
  });
}

/** The configured hooks path, or null when Git uses its own hooks folder. */
export async function hooksPathValue(root: string): Promise<string | null> {
  const configured = await readHooksPath(root);
  if (configured.exitCode !== 0 && configured.exitCode !== 1)
    throw new HookInstallationError(
      "Git could not read core.hooksPath. Run git config --get core.hooksPath to see why.",
    );
  return configured.exitCode === 1 ? null : configured.stdout;
}

/** The configured hooks path for advice: empty when unset or unreadable. */
export async function hooksPathForAdvice(root: string): Promise<string> {
  return (await readHooksPath(root)).stdout.trim();
}
