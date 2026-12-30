import { lstat } from "node:fs/promises";
import { joinSnapshotReaders } from "../../core/git/snapshot/work.js";
import type { SnapshotRegistry } from "../../core/project/snapshot-registry.js";
import { capturedSourceInput } from "../../core/project/source-capture.js";
import { LIMITS } from "../../shared/settings/limits.js";

export async function metadataFor(
  registry: SnapshotRegistry,
): Promise<Map<string, string>> {
  // Captured bytes/absence belong to their immutable source owner. Live
  // directories and links still validate inventory and containment changes.
  const entries = registry
    .entries()
    .filter(
      (entry) =>
        entry.kind !== "file" ||
        capturedSourceInput(registry.snapshotRoot, entry.repositoryPath) ===
          undefined,
    );
  const metadata = new Map<string, string>();
  for (
    let start = 0;
    start < entries.length;
    start += LIMITS.concurrency.metadataReads
  ) {
    const batch = await joinSnapshotReaders(
      entries
        .slice(start, start + LIMITS.concurrency.metadataReads)
        .map(async (entry) => {
          const value = await lstat(entry.absolutePath, { bigint: true });
          return [
            entry.absolutePath,
            `${value.dev}:${value.ino}:${value.mode}:${value.size}:${value.mtimeNs}:${value.ctimeNs}`,
          ] as const;
        }),
    );
    for (const [path, value] of batch) metadata.set(path, value);
  }
  return metadata;
}

export function equalMetadata(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  return (
    left.size === right.size &&
    [...left].every(([path, value]) => right.get(path) === value)
  );
}
