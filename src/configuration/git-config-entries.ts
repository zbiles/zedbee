import { ConfigError } from "./config-error.js";
import { LIMITS } from "../settings/limits.js";
import type { GitClient } from "../git/client.js";
import { basename } from "node:path";
import { isGitResourceFailure, unreadableGitConfig } from "./git-config.js";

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

const INTENT_TO_ADD_FLAG = 0x20000000;
const INDEX_DEBUG_METADATA =
  /^  ctime: \d+:\d+\n  mtime: \d+:\d+\n  dev: \d+\tino: \d+\n  uid: \d+\tgid: \d+\n  size: \d+\tflags: ([\da-f]+)(?:\n|$)/u;

export function parseIntentToAddPaths(
  output: string,
  configPath: string,
): ReadonlySet<string> {
  const paths = new Set<string>();
  let remaining = output;
  while (remaining !== "") {
    const pathEnd = remaining.indexOf("\0");
    if (pathEnd === -1) {
      throw unreadableGitConfig(configPath, "the Git index");
    }
    const path = remaining.slice(0, pathEnd);
    const metadata = remaining.slice(pathEnd + 1);
    const match = INDEX_DEBUG_METADATA.exec(metadata);
    if (match === null) {
      throw unreadableGitConfig(configPath, "the Git index");
    }
    if ((Number.parseInt(match[1]!, 16) & INTENT_TO_ADD_FLAG) !== 0) {
      paths.add(path);
    }
    remaining = metadata.slice(match[0].length);
  }
  return paths;
}

export function parseIndexEntries(
  output: string,
  configPath: string,
): IndexEntry[] {
  return output
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const separator = record.indexOf("\t");
      const header = separator === -1 ? "" : record.slice(0, separator);
      const path = separator === -1 ? "" : record.slice(separator + 1);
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
      ...(signal === undefined ? {} : { signal }),
    }),
    git.run(["ls-files", "--debug", "-z", "--", ...pathspecs], {
      maxOutputBytes: LIMITS.git.indexQueryBytes,
      ...(signal === undefined ? {} : { signal }),
    }),
  ]);
  const intentToAdd = parseIntentToAddPaths(debug.stdout, configPath);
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
      const separator = record.indexOf("\t");
      const header = separator === -1 ? "" : record.slice(0, separator);
      const path = separator === -1 ? "" : record.slice(separator + 1);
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

export async function targetTreeEntries(
  git: GitClient,
  targetCommit: string,
  repositoryPaths: readonly string[],
  configPath: string,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, TreeEntry>> {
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
        ...(signal === undefined ? {} : { signal }),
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
