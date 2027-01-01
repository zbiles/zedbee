import { withoutByteOrderMark } from "../../../../shared/utf8.js";
import type * as ts from "typescript";
import { dirname, relative, resolve, sep } from "node:path";
import {
  isContainedPath,
  normalizeRepositoryPath,
  relativeRepositoryPath,
} from "../../../../shared/repository-path.js";
import type { CapturedDependencies } from "../../cache/captured-dependencies.js";
import type { LinkedFolders } from "../linked-folders.js";
import type { WorkspaceDirectoryAlias } from "../dependency-resolution-path.js";

/** Everything the programs built from one snapshot share: the captured files,
 * the installation they may read, and a record of what they used. */
export interface SnapshotProgramState {
  readonly repositoryRoot: string;
  readonly snapshotRoot: string;
  readonly packageRoot: string;
  readonly typescriptLibraryRoot: string;
  readonly workspaceAlias: WorkspaceDirectoryAlias | undefined;
  readonly dependencies: CapturedDependencies;
  /** Which documentation comments to parse; all of them by default. */
  readonly jsDocParsingMode: ts.JSDocParsingMode | undefined;
  /** Captured sources by absolute path. */
  readonly files: ReadonlyMap<string, string>;
  readonly linkedFolders: LinkedFolders;
  /** Directory keys of every captured file and its ancestors. */
  readonly snapshotDirectories: ReadonlySet<string>;
  readonly localReads: Set<string>;
  readonly packageReads: Set<string>;
  readonly writes: string[];
  /** Resolved imports, by compiler node identity. */
  readonly edges: Map<string, Set<string>>;
}

export function directoryKey(path: string): string {
  // Match path.relative's case-insensitive containment on Windows.
  return sep === "\\" ? path.toLowerCase() : path;
}

export function captureSnapshotFiles(
  snapshotRoot: string,
  files: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(files).map(([path, source]) => [
      resolve(snapshotRoot, ...normalizeRepositoryPath(path).split("/")),
      withoutByteOrderMark(source),
    ]),
  );
}

export function indexSnapshotDirectories(
  files: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const snapshotDirectories = new Set<string>();
  for (const file of files.keys()) {
    // Include the file itself: the original containment check accepted equality.
    let directory = directoryKey(file);
    while (!snapshotDirectories.has(directory)) {
      snapshotDirectories.add(directory);
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return snapshotDirectories;
}

/** The names of the folders directly inside a captured one. */
export function capturedDirectories(
  files: ReadonlyMap<string, string>,
  directory: string,
): string[] {
  const names = new Set<string>();
  for (const file of files.keys()) {
    const [name, inside] = normalizeRepositoryPath(
      relative(directory, file),
    ).split("/");
    if (name !== undefined && name !== ".." && inside !== undefined)
      names.add(name);
  }
  return [...names];
}

export function repositoryPath(
  snapshotRoot: string,
  path: string,
): string | undefined {
  const absolute = resolve(path);
  if (!isContainedPath(snapshotRoot, absolute)) return undefined;
  return relativeRepositoryPath(snapshotRoot, absolute) || ".";
}

export function compilerNodeIdentity(
  snapshotRoot: string,
  path: string,
): string {
  return repositoryPath(snapshotRoot, path) ?? resolve(path);
}

// A materialized snapshot is represented by the captured input map. A
// speculative alias lookup (including a Node builtin such as node:events)
// is an inventory miss, not a lookup in the live installation.
export function isSnapshotPath(
  { repositoryRoot, snapshotRoot }: SnapshotProgramState,
  candidate: string,
): boolean {
  return (
    snapshotRoot !== repositoryRoot && isContainedPath(snapshotRoot, candidate)
  );
}

/** Whether a file that is not captured may be read from the installation. */
export function dependencyFileAllowed(
  state: SnapshotProgramState,
  candidate: string,
): boolean {
  return (
    !isSnapshotPath(state, candidate) &&
    state.dependencies.fileExists(candidate)
  );
}
