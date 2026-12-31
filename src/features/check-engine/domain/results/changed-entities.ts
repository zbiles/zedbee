import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import type {
  ChangedEntity,
  Observation,
} from "../../../../core/findings/types.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import pLimit from "p-limit";
import { readContainedFile } from "../../../../core/files/read-contained-file.js";

export async function changedEntities(
  context: CheckRunContext,
  targetObservations: readonly Observation[],
  registry: SnapshotRegistry | undefined,
): Promise<readonly ChangedEntity[]> {
  const files = [
    ...new Set(
      targetObservations
        // Only syntax entities can match collectChangedEntities identities.
        // Analyzer entities, such as Knip dependencies in package.json, still
        // participate in baseline comparison and project-delta attribution.
        .filter((observation) =>
          ["function", "class", "method"].includes(
            observation.entity?.kind ?? "",
          ),
        )
        .map((observation) => observation.entity?.file)
        .filter((file): file is string => file !== undefined)
        .filter(
          (file) =>
            (context.changeSet.files.get(file)?.addedRanges.length ?? 0) > 0,
        ),
    ),
  ].sort(compareCodeUnits);
  if (files.length === 0) return Object.freeze([]);
  if (registry === undefined) {
    throw new TypeError("Changed entity source was not validated");
  }

  // Loads the TypeScript compiler, which most commands never need.
  const { collectChangedEntities } =
    await import("../../../../core/findings/attribution/entities.js");
  const limit = pLimit(4);
  const perFile = await Promise.all(
    files.map((file) =>
      limit(async () => {
        const ranges = context.changeSet.files.get(file)?.addedRanges ?? [];
        const source = await readContainedFile(registry, file);
        return collectChangedEntities(source, file, ranges);
      }),
    ),
  );
  return Object.freeze(perFile.flat());
}
