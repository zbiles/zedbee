import { dirname } from "node:path";
import type { GitClient } from "../client.js";
import { containedPath, invalidSelectedPath } from "./contained-path.js";
import { SnapshotError } from "./path.js";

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

export function parseStagedEntries(output: string): SnapshotEntry[] {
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

const INTENT_TO_ADD_FLAG = 0x20000000;

const INDEX_DEBUG_METADATA =
  /^  ctime: \d+:\d+\n  mtime: \d+:\d+\n  dev: \d+\tino: \d+\n  uid: \d+\tgid: \d+\n  size: \d+\tflags: ([\da-f]+)(?:\n|$)/;

export function parseIntentToAddPaths(output: string): Set<string> {
  const paths = new Set<string>();
  let remaining = output;
  while (remaining !== "") {
    const pathEnd = remaining.indexOf("\0");
    if (pathEnd === -1) throw new Error("Git returned invalid index metadata.");
    const path = remaining.slice(0, pathEnd);
    const metadata = remaining.slice(pathEnd + 1);
    const match = INDEX_DEBUG_METADATA.exec(metadata);
    if (match === null) throw new Error("Git returned invalid index metadata.");
    if ((Number.parseInt(match[1]!, 16) & INTENT_TO_ADD_FLAG) !== 0) {
      paths.add(path);
    }
    remaining = metadata.slice(match[0].length);
  }
  return paths;
}

export function validateEntryPaths(
  repositoryRoot: string,
  entries: readonly SnapshotEntry[],
): void {
  const paths = new Set<string>();
  for (const entry of entries) {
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
  return staged.filter((entry) => !intentToAdd.has(entry.path));
}

export function symlinkPathsOf(entries: readonly SnapshotEntry[]): string[] {
  return entries
    .filter((entry) => entry.mode === "120000")
    .map((entry) => entry.path);
}
