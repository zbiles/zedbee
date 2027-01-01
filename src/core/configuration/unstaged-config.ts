import { join } from "node:path";
import { isMissingPathError } from "../../shared/path-errors.js";
import { LIMITS } from "../../shared/settings/limits.js";
import type { GitClient } from "../git/client.js";
import { readWorkingTreeConfig } from "./load-config.js";
import { CONFIG_FILENAME, repositoryConfigPath } from "./selection-path.js";

/** Line endings and outer blank space may differ without changing a setting. */
function sameSettings(left: string, right: string): boolean {
  const comparable = (text: string) => text.replaceAll("\r\n", "\n").trim();
  return comparable(left) === comparable(right);
}

/**
 * The settings file's repository path when its saved text is not what is
 * staged. Git compares files by running any filter the repository configures,
 * so the texts are compared here instead.
 */
export async function unstagedConfigPath(
  repositoryRoot: string,
  git: GitClient,
  explicitConfigPath?: string,
): Promise<string | undefined> {
  const configPath =
    explicitConfigPath ?? join(repositoryRoot, CONFIG_FILENAME);
  const path = repositoryConfigPath(repositoryRoot, configPath);
  if (path === undefined) return undefined;
  let saved: string;
  try {
    saved = await readWorkingTreeConfig(configPath);
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
  const staged = await git.tryRun(["cat-file", "blob", `:0:${path}`], {
    maxOutputBytes: LIMITS.files.configBytes,
  });
  return staged.exitCode === 0 && sameSettings(staged.stdout, saved)
    ? undefined
    : path;
}
