import type { BigIntStats } from "node:fs";
import type { SnapshotRegistry } from "./snapshot-registry.js";
import { RepositoryInspectionError } from "./types.js";

export interface SnapshotIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

export interface SnapshotRegistryEntry {
  readonly repositoryPath: string;
  readonly absolutePath: string;
  readonly canonicalPath: string;
  readonly kind: "directory" | "file" | "symlink";
  readonly targetKind: "directory" | "file";
  readonly lexicalIdentity: SnapshotIdentity;
  readonly targetIdentity: SnapshotIdentity;
}

export interface SnapshotRegistry {
  readonly snapshotRoot: string;
  readonly unavailableSymlinks?: ReadonlyMap<string, RepositoryInspectionError>;
  exact(repositoryPath: string): SnapshotRegistryEntry | undefined;
  resolve(repositoryPath: string): SnapshotRegistryEntry | undefined;
  entries(): readonly SnapshotRegistryEntry[];
}

export function identitiesMatch(
  metadata: BigIntStats,
  expected: SnapshotIdentity,
): boolean {
  return metadata.dev === expected.device && metadata.ino === expected.inode;
}

export function pathExists(registry: SnapshotRegistry, path: string): boolean {
  return registry.resolve(path)?.targetKind === "file";
}
