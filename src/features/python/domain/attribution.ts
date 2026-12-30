import { compareObservationSets } from "../../../core/findings/attribution/compare.js";
import { pairLocationObservations } from "../../../core/findings/attribution/pair-locations.js";
import type { Finding, Observation } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";

/** Pair unchanged lines and renames before attributing findings to changed lines. */
export function comparePythonDiagnostics({
  baseline,
  target,
  baselineFiles,
  targetFiles,
  changes,
}: {
  readonly baseline: readonly Observation[];
  readonly target: readonly Observation[];
  readonly baselineFiles: Readonly<Record<string, string>>;
  readonly targetFiles: Readonly<Record<string, string>>;
  readonly changes: ChangeSet;
}): Finding[] {
  const paired = pairLocationObservations(
    { observations: baseline, files: baselineFiles },
    { observations: target, files: targetFiles },
    changes,
  );
  return compareObservationSets(
    paired.baselineObservations,
    paired.targetObservations,
    {
      changedPaths: [...changes.files.values()]
        .filter((file) => file.status !== "deleted")
        .map((file) => file.path),
      changedEntityIdentities: [],
      repositoryDelta: false,
      addedRanges: [...changes.files.values()].flatMap((file) =>
        file.addedRanges.map((range) => ({ file: file.path, ...range })),
      ),
    },
  );
}
