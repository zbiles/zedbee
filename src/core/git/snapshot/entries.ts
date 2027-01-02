import { parseIntentToAddPaths } from "../index-debug.js";
import { dirname } from "node:path";
import type { GitClient } from "../client.js";
import { containedPath, invalidSelectedPath } from "./contained-path.js";
import { SnapshotError, SnapshotFileNameError } from "./path.js";

type SnapshotEntryMode = "100644" | "100755" | "120000" | "160000";

export interface SnapshotEntry {
  mode: SnapshotEntryMode;
  objectId: string;
  path: string;
}

const OBJECT_ID = "(?:[\\da-f]{40}|[\\da-f]{64})";

const STAGED_ENTRY = new RegExp(
  `^([0-7]{6}) (${OBJECT_ID}) ([0-3])\\t([\\s\\S]+)$`,
  "u",
);

const TREE_ENTRY = new RegExp(
  `^([0-7]{6}) (blob|commit) (${OBJECT_ID})\\t([\\s\\S]+)$`,
  "u",
);

function supportedMode(mode: string): mode is SnapshotEntryMode {
  return (
    mode === "100644" ||
    mode === "100755" ||
    mode === "120000" ||
    mode === "160000"
  );
}

function nulRecords(output: string): string[] {
  if (output === "") return [];
  if (!output.endsWith("\0")) return invalidSelectedPath();
  return output.slice(0, -1).split("\0");
}

function parseStagedEntries(output: string): SnapshotEntry[] {
  return nulRecords(output).map((record) => {
    const match = STAGED_ENTRY.exec(record);
    if (match === null || !supportedMode(match[1]!)) {
      return invalidSelectedPath();
    }
    if (match[3] !== "0") {
      throw new SnapshotError(
        "UNRESOLVED_INDEX",
        "Zedbee cannot build a staged snapshot while the index has unresolved entries.",
      );
    }
    return { mode: match[1], objectId: match[2]!, path: match[4]! };
  });
}

function parseTreeEntries(output: string): SnapshotEntry[] {
  return nulRecords(output).map((record) => {
    const match = TREE_ENTRY.exec(record);
    if (match === null || !supportedMode(match[1]!)) {
      return invalidSelectedPath();
    }
    const expectedType = match[1] === "160000" ? "commit" : "blob";
    if (match[2] !== expectedType) return invalidSelectedPath();
    return { mode: match[1], objectId: match[3]!, path: match[4]! };
  });
}

function validateEntryPaths(
  repositoryRoot: string,
  entries: readonly SnapshotEntry[],
): void {
  const paths = new Set<string>();
  for (const entry of entries) {
    if (entry.path.includes("\uFFFD"))
      throw new SnapshotFileNameError(entry.path);
    if (
      containedPath(repositoryRoot, entry.path) === undefined ||
      paths.has(entry.path)
    ) {
      return invalidSelectedPath();
    }
    paths.add(entry.path);
  }
  for (const path of paths) {
    let parent = dirname(path);
    while (parent !== ".") {
      if (paths.has(parent)) return invalidSelectedPath();
      parent = dirname(parent);
    }
  }
}

export async function readCommitEntries(
  repositoryRoot: string,
  git: GitClient,
  commit: string,
  signal?: AbortSignal,
): Promise<SnapshotEntry[]> {
  const output = await git.run(
    ["ls-tree", "-r", "-z", "--full-tree", commit],
    signal === undefined ? {} : { signal },
  );
  const entries = parseTreeEntries(output.stdout);
  validateEntryPaths(repositoryRoot, entries);
  return entries;
}

function runOptions(signal: AbortSignal | undefined) {
  return signal === undefined ? {} : { signal };
}

/** Refuse an index with merge conflicts before any snapshot root is created. */
export async function assertResolvedIndex(
  git: GitClient,
  signal?: AbortSignal,
): Promise<void> {
  const unresolved = await git.run(
    ["ls-files", "--unmerged", "-z"],
    runOptions(signal),
  );
  if (unresolved.stdout === "") return;
  throw new SnapshotError(
    "UNRESOLVED_INDEX",
    "Zedbee cannot build a staged snapshot while the index has unresolved entries.",
  );
}

/** Staged entries, without paths that are only marked as intended additions. */
export async function readIndexEntries(
  repositoryRoot: string,
  git: GitClient,
  signal?: AbortSignal,
): Promise<SnapshotEntry[]> {
  const options = runOptions(signal);
  const staged = parseStagedEntries(
    (await git.run(["ls-files", "--stage", "-z"], options)).stdout,
  );
  validateEntryPaths(repositoryRoot, staged);
  const intentToAdd = parseIntentToAddPaths(
    (await git.run(["ls-files", "--debug", "-z"], options)).stdout,
  );
  if (intentToAdd === undefined)
    throw new Error("Git returned invalid index metadata.");
  return staged.filter((entry) => !intentToAdd.has(entry.path));
}

export function symlinkPathsOf(entries: readonly SnapshotEntry[]): string[] {
  return entries
    .filter((entry) => entry.mode === "120000")
    .map((entry) => entry.path);
}
