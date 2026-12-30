import { digestContainedLineRange } from "../../../core/project/contained-lines.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { forEachConcurrently } from "./concurrency.js";
import type { missingCloneFragmentLocations } from "./normalize-clone.js";

type MissingFragment = ReturnType<typeof missingCloneFragmentLocations>[number];

/** Hash the source of clones whose text jscpd omitted, once per distinct range. */
export async function createFallbackTokenHashes(
  registry: SnapshotRegistry,
  missingFragments: readonly MissingFragment[],
  digest: typeof digestContainedLineRange = digestContainedLineRange,
): Promise<ReadonlyMap<number, string>> {
  const uniqueRanges = new Map<
    string,
    {
      readonly location: MissingFragment["location"];
      readonly indexes: number[];
    }
  >();
  for (const { index, location } of missingFragments) {
    const key = JSON.stringify([
      location.file,
      location.startLine,
      location.endLine,
    ]);
    const existing = uniqueRanges.get(key);
    if (existing === undefined) {
      uniqueRanges.set(key, { location, indexes: [index] });
    } else {
      existing.indexes.push(index);
    }
  }

  const ranges = [...uniqueRanges.values()];
  const hashes = new Map<number, string>();
  await forEachConcurrently(
    ranges,
    LIMITS.concurrency.fallbackDigests,
    async (range) => {
      const hash = await digest(
        registry,
        range.location.file,
        range.location.startLine,
        range.location.endLine,
      );
      for (const index of range.indexes) hashes.set(index, hash);
    },
  );
  return hashes;
}
