import { defined } from "../../shared/defined.js";
import type { GitClient } from "../git/client.js";
import { basename, join } from "node:path";
import {
  CONFIG_FILENAME,
  repositoryConfigPath,
  UNSUPPORTED_CONFIG_FILENAMES,
} from "./selection-path.js";
import type { ResolvedConfig } from "./resolved-config.js";
import { resolveConfig } from "./profiles.js";
import { parseConfigSource } from "./parse-config.js";
import { ConfigError, unsupportedConfigFile } from "./config-error.js";
import {
  type GitConfigLocation,
  isGitResourceFailure,
  missingExplicitGitConfig,
  unreadableGitConfig,
} from "./git-config-errors.js";
import { LIMITS } from "../../shared/settings/limits.js";
import {
  indexedEntries,
  type IndexEntry,
  singleRegularEntry,
  singleRegularTreeEntry,
  targetTreeEntries,
} from "./git-config-entries.js";

function gitCandidatePaths(
  repositoryPath: string,
  explicitConfigPath: string | undefined,
): readonly string[] {
  return explicitConfigPath === undefined
    ? [CONFIG_FILENAME, ...UNSUPPORTED_CONFIG_FILENAMES]
    : [repositoryPath];
}

function missingGitConfig({
  repositoryRoot,
  configPath,
  explicitConfigPath,
  location,
  isPresent,
}: {
  readonly repositoryRoot: string;
  readonly configPath: string;
  readonly explicitConfigPath: string | undefined;
  readonly location: GitConfigLocation;
  readonly isPresent: (filename: string) => boolean;
}): ResolvedConfig {
  if (explicitConfigPath !== undefined) {
    throw missingExplicitGitConfig(configPath, location);
  }
  const unsupported = UNSUPPORTED_CONFIG_FILENAMES.find(isPresent);
  if (unsupported !== undefined) {
    throw unsupportedConfigFile(repositoryRoot, unsupported);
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

async function readGitConfigBlob({
  git,
  objectId,
  configPath,
  location,
  signal,
}: {
  readonly git: GitClient;
  readonly objectId: string;
  readonly configPath: string;
  readonly location: GitConfigLocation;
  readonly signal: AbortSignal | undefined;
}): Promise<ResolvedConfig> {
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
    return missingGitConfig({
      repositoryRoot,
      configPath,
      explicitConfigPath,
      location: "the Git index",
      isPresent: (filename) => (entries.get(filename) ?? []).length > 0,
    });
  }

  const entry = singleRegularEntry(selectedEntries, configPath);
  return readGitConfigBlob({
    git,
    objectId: entry.objectId,
    configPath,
    location: "the Git index",
    signal,
  });
}

export interface CommitConfigOptions {
  readonly repositoryRoot: string;
  readonly git: GitClient;
  readonly targetCommit: string;
  readonly explicitConfigPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export async function loadConfigFromCommit({
  repositoryRoot,
  git,
  targetCommit,
  explicitConfigPath,
  signal,
}: CommitConfigOptions): Promise<ResolvedConfig> {
  const { configPath, repositoryPath } = selectGitConfigPath(
    repositoryRoot,
    explicitConfigPath,
  );

  const candidatePaths = gitCandidatePaths(repositoryPath, explicitConfigPath);
  const entries = await targetTreeEntries({
    git,
    targetCommit,
    repositoryPaths: candidatePaths,
    configPath,
    signal,
  });
  const entry = entries.get(repositoryPath);
  if (entry === undefined) {
    return missingGitConfig({
      repositoryRoot,
      configPath,
      explicitConfigPath,
      location: "the target Git commit",
      isPresent: (filename) => entries.has(filename),
    });
  }

  const regularEntry = singleRegularTreeEntry(entry, configPath);
  return readGitConfigBlob({
    git,
    objectId: regularEntry.objectId,
    configPath,
    location: "the target Git commit",
    signal,
  });
}
