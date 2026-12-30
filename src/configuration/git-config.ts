import { defined } from "../shared/defined.js";
import type { GitClient } from "../git/client.js";
import { basename, join } from "node:path";
import { GitCommandError } from "../git/errors.js";
import { CONFIG_FILENAME, repositoryConfigPath } from "./selection-path.js";
import type { ResolvedConfig } from "./resolved-config.js";
import { resolveConfig } from "./profiles.js";
import { parseConfigSource } from "./parse-config.js";
import { UNSUPPORTED_CONFIG_FILENAMES } from "./load-config.js";
import { ConfigError } from "./config-error.js";
import { LIMITS } from "../settings/limits.js";
import {
  indexedEntries,
  type IndexEntry,
  singleRegularEntry,
  singleRegularTreeEntry,
  targetTreeEntries,
} from "./git-config-entries.js";

export function isGitResourceFailure(error: unknown): boolean {
  return (
    error instanceof GitCommandError &&
    (error.code === "GIT_ABORTED" || error.code === "GIT_HARD_TIMEOUT")
  );
}

type GitConfigLocation = "the Git index" | "the target Git commit";

function gitCandidatePaths(
  repositoryPath: string,
  explicitConfigPath: string | undefined,
): readonly string[] {
  return explicitConfigPath === undefined
    ? [CONFIG_FILENAME, ...UNSUPPORTED_CONFIG_FILENAMES]
    : [repositoryPath];
}

function missingGitConfig(
  repositoryRoot: string,
  configPath: string,
  explicitConfigPath: string | undefined,
  location: GitConfigLocation,
  isPresent: (filename: string) => boolean,
): ResolvedConfig {
  if (explicitConfigPath !== undefined) {
    throw missingExplicitGitConfig(configPath, location);
  }
  const unsupported = UNSUPPORTED_CONFIG_FILENAMES.find(isPresent);
  if (unsupported !== undefined) {
    throw unsupportedGitConfig(repositoryRoot, unsupported);
  }
  return resolveConfig(undefined);
}

function selectGitConfigPath(
  repositoryRoot: string,
  explicitConfigPath?: string,
) {
  const configPath =
    explicitConfigPath ?? join(repositoryRoot, CONFIG_FILENAME);
  const repositoryPath = repositoryConfigPath(repositoryRoot, configPath);
  if (repositoryPath === undefined) {
    throw new ConfigError(
      "CONFIG_INVALID",
      "Selected configuration must be inside the repository.",
      configPath,
    );
  }
  return { configPath, repositoryPath };
}

async function readGitConfigBlob(
  git: GitClient,
  objectId: string,
  configPath: string,
  location: GitConfigLocation,
  signal?: AbortSignal,
): Promise<ResolvedConfig> {
  let source: Awaited<ReturnType<GitClient["run"]>>;
  try {
    source = await git.run(["cat-file", "blob", objectId], {
      maxOutputBytes: LIMITS.files.configBytes,
      ...defined({ signal }),
    });
  } catch (error) {
    if (signal?.aborted === true || isGitResourceFailure(error)) throw error;
    throw new ConfigError(
      "CONFIG_INVALID",
      `Zedbee configuration ${basename(configPath)} is too large or could not be read safely from ${location}.`,
      configPath,
    );
  }
  return parseConfigSource(source.stdout, configPath);
}

export function unreadableGitConfig(
  configPath: string,
  location: GitConfigLocation,
): ConfigError {
  return new ConfigError(
    "CONFIG_INVALID",
    `Zedbee could not safely read ${basename(configPath)} from ${location}.`,
    configPath,
  );
}

function missingExplicitGitConfig(
  configPath: string,
  location: GitConfigLocation,
): ConfigError {
  return new ConfigError(
    "CONFIG_INVALID",
    `Zedbee configuration file ${basename(configPath)} does not exist in ${location}.`,
    configPath,
  );
}

export function unsupportedGitConfig(
  repositoryRoot: string,
  filename: string,
): ConfigError {
  return new ConfigError(
    "CONFIG_UNSUPPORTED",
    `Unsupported Zedbee configuration file ${filename}; use ${CONFIG_FILENAME}.`,
    join(repositoryRoot, filename),
  );
}

export async function loadConfigFromIndex(
  repositoryRoot: string,
  git: GitClient,
  explicitConfigPath?: string,
  signal?: AbortSignal,
): Promise<ResolvedConfig> {
  const { configPath, repositoryPath } = selectGitConfigPath(
    repositoryRoot,
    explicitConfigPath,
  );
  const candidatePaths = gitCandidatePaths(repositoryPath, explicitConfigPath);
  let entries: ReadonlyMap<string, readonly IndexEntry[]>;
  try {
    entries = await indexedEntries(git, candidatePaths, configPath, signal);
  } catch (error) {
    if (
      signal?.aborted === true ||
      error instanceof ConfigError ||
      isGitResourceFailure(error)
    ) {
      throw error;
    }
    throw unreadableGitConfig(configPath, "the Git index");
  }
  const selectedEntries = entries.get(repositoryPath) ?? [];
  if (selectedEntries.length === 0) {
    return missingGitConfig(
      repositoryRoot,
      configPath,
      explicitConfigPath,
      "the Git index",
      (filename) => (entries.get(filename) ?? []).length > 0,
    );
  }

  const entry = singleRegularEntry(selectedEntries, configPath);
  return readGitConfigBlob(
    git,
    entry.objectId,
    configPath,
    "the Git index",
    signal,
  );
}

export async function loadConfigFromCommit(
  repositoryRoot: string,
  git: GitClient,
  targetCommit: string,
  explicitConfigPath?: string,
  signal?: AbortSignal,
): Promise<ResolvedConfig> {
  const { configPath, repositoryPath } = selectGitConfigPath(
    repositoryRoot,
    explicitConfigPath,
  );

  const candidatePaths = gitCandidatePaths(repositoryPath, explicitConfigPath);
  const entries = await targetTreeEntries(
    git,
    targetCommit,
    candidatePaths,
    configPath,
    signal,
  );
  const entry = entries.get(repositoryPath);
  if (entry === undefined) {
    return missingGitConfig(
      repositoryRoot,
      configPath,
      explicitConfigPath,
      "the target Git commit",
      (filename) => entries.has(filename),
    );
  }

  const regularEntry = singleRegularTreeEntry(entry, configPath);
  return readGitConfigBlob(
    git,
    regularEntry.objectId,
    configPath,
    "the target Git commit",
    signal,
  );
}
