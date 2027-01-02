import type { FileIdentity } from "./file-identity.js";
import type { RepositoryInspectionError } from "./inspection-error.js";

export interface SnapshotRegistryEntry {
  readonly repositoryPath: string;
  readonly absolutePath: string;
  readonly canonicalPath: string;
  readonly kind: "directory" | "file" | "symlink";
  readonly targetKind: "directory" | "file";
  readonly lexicalIdentity: FileIdentity;
  readonly targetIdentity: FileIdentity;
}

export interface SnapshotRegistry {
  readonly snapshotRoot: string;
  readonly unavailableSymlinks?: ReadonlyMap<string, RepositoryInspectionError>;
  exact(repositoryPath: string): SnapshotRegistryEntry | undefined;
  resolve(repositoryPath: string): SnapshotRegistryEntry | undefined;
  entries(): readonly SnapshotRegistryEntry[];
}

export function pathExists(registry: SnapshotRegistry, path: string): boolean {
  return registry.resolve(path)?.targetKind === "file";
}
