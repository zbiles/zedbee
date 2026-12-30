import { defined } from "../shared/defined.js";
import { parseIntentToAddPaths } from "../git/index-debug.js";
import { ConfigError } from "./config-error.js";
import { LIMITS } from "../settings/limits.js";
import type { GitClient } from "../git/client.js";
import { basename } from "node:path";
import {
  isGitResourceFailure,
  unreadableGitConfig,
} from "./git-config-errors.js";

export interface IndexEntry {
  readonly mode: string;
  readonly objectId: string;
  readonly stage: string;
  readonly path: string;
}

export interface TreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly objectId: string;
  readonly path: string;
}

/** Git separates an entry's fields from its path with a tab. */
function splitRecord(record: string): { header: string; path: string } {
  const separator = record.indexOf("\t");
  return separator === -1
    ? { header: "", path: "" }
    : { header: record.slice(0, separator), path: record.slice(separator + 1) };
}

export function parseIndexEntries(
  output: string,
  configPath: string,
): IndexEntry[] {
  return output
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const { header, path } = splitRecord(record);
      const match = /^(\d{6}) ([0-9a-f]+) ([0-3])$/u.exec(header);
      if (match === null || path === "") {
        throw unreadableGitConfig(configPath, "the Git index");
      }
      return {
        mode: match[1]!,
        objectId: match[2]!,
        stage: match[3]!,
        path,
      };
    });
}

export function literalPathspec(path: string): string {
  return `:(literal)${path}`;
}

export async function indexedEntries(
  git: GitClient,
  paths: readonly string[],
  configPath: string,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, readonly IndexEntry[]>> {
  const pathspecs = paths.map(literalPathspec);
  const [result, debug] = await Promise.all([
    git.run(["ls-files", "--stage", "-z", "--", ...pathspecs], {
      maxOutputBytes: LIMITS.git.indexQueryBytes,
      ...defined({ signal }),
    }),
    git.run(["ls-files", "--debug", "-z", "--", ...pathspecs], {
      maxOutputBytes: LIMITS.git.indexQueryBytes,
      ...defined({ signal }),
    }),
  ]);
  const intentToAdd = parseIntentToAddPaths(debug.stdout);
  if (intentToAdd === undefined)
    throw unreadableGitConfig(configPath, "the Git index");
  const grouped = new Map<string, IndexEntry[]>();
  for (const entry of parseIndexEntries(result.stdout, configPath)) {
    if (intentToAdd.has(entry.path)) continue;
    const entries = grouped.get(entry.path) ?? [];
    entries.push(entry);
    grouped.set(entry.path, entries);
  }
  return grouped;
}

export function singleRegularEntry(
  entries: readonly IndexEntry[],
  configPath: string,
): IndexEntry {
  const entry = entries[0];
  if (
    entries.length !== 1 ||
    entry === undefined ||
    entry.stage !== "0" ||
    (entry.mode !== "100644" && entry.mode !== "100755")
  ) {
    throw new ConfigError(
      "CONFIG_INVALID",
      `Zedbee configuration ${basename(configPath)} must be a regular resolved file in the Git index.`,
      configPath,
    );
  }
  return entry;
}

function parseTreeEntries(output: string, configPath: string): TreeEntry[] {
  if (output === "") return [];
  if (!output.endsWith("\0")) {
    throw unreadableGitConfig(configPath, "the target Git commit");
  }
  return output
    .slice(0, -1)
    .split("\0")
    .map((record) => {
      const { header, path } = splitRecord(record);
      const match = /^(\d{6}) ([a-z]+) ([0-9a-f]{40}|[0-9a-f]{64})$/u.exec(
        header,
      );
      if (match === null || path === "") {
        throw unreadableGitConfig(configPath, "the target Git commit");
      }
      return {
        mode: match[1]!,
        type: match[2]!,
        objectId: match[3]!,
        path,
      };
    });
}

export function singleRegularTreeEntry(
  entry: TreeEntry,
  configPath: string,
): TreeEntry {
  if (
    entry.type !== "blob" ||
    (entry.mode !== "100644" && entry.mode !== "100755")
  ) {
    throw new ConfigError(
      "CONFIG_INVALID",
      `Zedbee configuration ${basename(configPath)} must be a regular file in the target Git commit.`,
      configPath,
    );
  }
  return entry;
}

export async function targetTreeEntries({
  git,
  targetCommit,
  repositoryPaths,
  configPath,
  signal,
}: {
  readonly git: GitClient;
  readonly targetCommit: string;
  readonly repositoryPaths: readonly string[];
  readonly configPath: string;
  readonly signal: AbortSignal | undefined;
}): Promise<ReadonlyMap<string, TreeEntry>> {
  let result: Awaited<ReturnType<GitClient["run"]>>;
  try {
    result = await git.run(
      [
        "ls-tree",
        "-z",
        targetCommit,
        "--",
        ...repositoryPaths.map(literalPathspec),
      ],
      {
        maxOutputBytes: LIMITS.git.indexQueryBytes,
        ...defined({ signal }),
      },
    );
  } catch (error) {
    if (signal?.aborted === true || isGitResourceFailure(error)) throw error;
    throw unreadableGitConfig(configPath, "the target Git commit");
  }
  const entries = new Map<string, TreeEntry>();
  for (const entry of parseTreeEntries(result.stdout, configPath)) {
    if (!repositoryPaths.includes(entry.path) || entries.has(entry.path)) {
      throw unreadableGitConfig(configPath, "the target Git commit");
    }
    entries.set(entry.path, entry);
  }
  return entries;
}
