export type UnsupportedIndexEntryKind =
  "binary" | "git-lfs-pointer" | "submodule";

export interface UnsupportedIndexEntry {
  path: string;
  kind: UnsupportedIndexEntryKind;
}

export interface SnapshotPair {
  baselineDir: string;
  targetDir: string;
  baselineRef: string | null;
  targetRef: "index" | string;
  baselineUnsupportedEntries?: readonly UnsupportedIndexEntry[];
  baselineSymlinkPaths?: readonly string[];
  symlinkPaths?: readonly string[];
  unsupportedEntries: readonly UnsupportedIndexEntry[];
  cleanup(): Promise<void>;
}
