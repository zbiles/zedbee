import { dirname, resolve } from "node:path";
import * as ts from "typescript";
import type { LinkedFolders } from "./linked-folders.js";

export interface DirectoryEntries {
  readonly files: string[];
  readonly directories: string[];
}

/**
 * The matcher behind `ts.sys.readDirectory`. It is not in TypeScript's public
 * types, but Zedbee pins an exact version, and a test compares the results.
 */
export const { matchFiles } = ts as unknown as {
  matchFiles: (
    ...query: [
      root: string,
      extensions: readonly string[],
      excludes: readonly string[] | undefined,
      includes: readonly string[] | undefined,
      useCaseSensitiveFileNames: boolean,
      currentDirectory: string,
      depth: number | undefined,
      entriesOf: (directory: string) => DirectoryEntries,
      realpath: (path: string) => string,
    ]
  ) => string[];
};

/** The filters TypeScript passes to a host's `readDirectory`. */
export interface CapturedDirectoryQuery {
  readonly extensions: readonly string[];
  readonly excludes: readonly string[] | undefined;
  readonly includes: readonly string[] | undefined;
  readonly depth: number | undefined;
}

/** Files and folder links by absolute path. */
interface CapturedTree {
  readonly paths: Iterable<string>;
  readonly linkedFolders: LinkedFolders;
}

/** Every directory above the files, with its direct entries. */
export function directoryEntries({
  paths,
  linkedFolders,
}: CapturedTree): ReadonlyMap<string, DirectoryEntries> {
  const entries = new Map<string, DirectoryEntries>();
  const entriesOf = (directory: string): DirectoryEntries => {
    const known = entries.get(directory);
    if (known !== undefined) return known;
    const added: DirectoryEntries = { files: [], directories: [] };
    entries.set(directory, added);
    const parent = dirname(directory);
    if (parent !== directory)
      entriesOf(parent).directories.push(nameIn(parent, directory));
    return added;
  };
  for (const path of paths) {
    const directory = dirname(path);
    entriesOf(directory).files.push(nameIn(directory, path));
  }
  for (const link of linkedFolders.targets.keys()) {
    const directory = dirname(link);
    entriesOf(directory).directories.push(nameIn(directory, link));
  }
  return entries;
}

function nameIn(directory: string, path: string): string {
  return path.slice(directory.length).replace(/^[/\\]/u, "");
}

/** Lists captured files the way TypeScript would list them on disk. */
export function filterCapturedCompilerFiles(
  tree: CapturedTree,
  root: string,
  { extensions, excludes, includes, depth }: CapturedDirectoryQuery,
): string[] {
  const { linkedFolders } = tree;
  const entries = directoryEntries(tree);
  return matchFiles(
    root,
    extensions,
    excludes,
    includes,
    true,
    root,
    depth,
    (directory) =>
      entries.get(linkedFolders.realPath(resolve(directory))) ?? {
        files: [],
        directories: [],
      },
    (path) => linkedFolders.realPath(resolve(path)),
  );
}
