import { compareObservationSets } from "../../../core/findings/attribution/compare.js";
import { pairLocationObservations } from "../../../core/findings/attribution/pair-locations.js";
import type { Finding, Observation } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";

/** A problem on one line pairs exactly with the same line's earlier problem. */
function isOnOneLine({ location }: Observation): boolean {
  return (
    location?.startLine !== undefined &&
    (location.endLine ?? location.startLine) === location.startLine
  );
}

/**
 * Pair unchanged lines and renames, then attribute what is left to the changed
 * lines. A change can also cause a problem elsewhere in its file, such as an
 * undefined name after its import is deleted. That is only certain when the
 * earlier version was analyzed too and the problem fits on one line.
 */
export function comparePythonDiagnostics({
  baseline,
  target,
  baselineFiles,
  targetFiles,
  analyzedBefore,
  changes,
}: {
  readonly baseline: readonly Observation[];
  readonly target: readonly Observation[];
  readonly baselineFiles: Readonly<Record<string, string>>;
  readonly targetFiles: Readonly<Record<string, string>>;
  /** Target paths whose earlier version was analyzed in full. */
  readonly analyzedBefore: ReadonlySet<string>;
  readonly changes: ChangeSet;
}): Finding[] {
  const paired = pairLocationObservations(
    { observations: baseline, files: baselineFiles },
    { observations: target, files: targetFiles },
    changes,
  );
  const isCertain = (observation: Observation): boolean =>
    isOnOneLine(observation) && analyzedBefore.has(observation.location!.file);
  return [true, false].flatMap((certain) =>
    compareObservationSets(
      paired.baselineObservations,
      paired.targetObservations.filter(
        (observation) => isCertain(observation) === certain,
      ),
      {
        changedPaths: [...changes.files.values()]
          .filter((file) => file.status !== "deleted")
          .map((file) => file.path),
        changedEntityIdentities: [],
        repositoryDelta: false,
        projectDelta: certain,
        addedRanges: [...changes.files.values()].flatMap((file) =>
          file.addedRanges.map((range) => ({ file: file.path, ...range })),
        ),
      },
    ),
  );
}
