import { LIMITS } from "../../settings/limits.js";
import { createHash } from "node:crypto";
import { diffLines } from "diff";
import type { Observation, SourceLocation } from "../types.js";
import type { ChangeSet } from "../../git/change-set.js";
import { renamedPaths } from "./renamed-paths.js";

export interface SnapshotLocationObservations {
  readonly observations: readonly Observation[];
  readonly files: Readonly<Record<string, string>>;
}

function anchoredOpening(observation: Observation): boolean {
  return (
    observation.check === "reactAccessibility" &&
    observation.rule === "jsx-a11y/no-noninteractive-element-interactions"
  );
}

function comparisonIdentity(
  observation: Observation,
  location = observation.location,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        observation.rule,
        location?.file,
        location?.startLine,
        location?.startColumn,
        anchoredOpening(observation) ? null : location?.endLine,
        anchoredOpening(observation) ? null : location?.endColumn,
        observation.comparisonIdentity ?? observation.message,
      ]),
    )
    .digest("hex");
}

interface UnchangedLineSpan {
  readonly baselineStart: number;
  readonly targetStart: number;
  readonly count: number;
}

/** Line runs that `diffLines` reports as unchanged between two snapshots. */
function unchangedLineSpans(
  before: string,
  after: string,
): readonly UnchangedLineSpan[] {
  const components = diffLines(before, after, {
    timeout: LIMITS.results.lineDiffMs,
  });
  if (components === undefined)
    throw new Error("Diagnostic comparison timed out.");
  const mapped: UnchangedLineSpan[] = [];
  let baselineLine = 1;
  let targetLine = 1;
  for (const component of components) {
    const count = component.count ?? 0;
    if (!component.added && !component.removed) {
      mapped.push({
        baselineStart: baselineLine,
        targetStart: targetLine,
        count,
      });
    }
    if (!component.added) baselineLine += count;
    if (!component.removed) targetLine += count;
  }
  return mapped;
}

/** Pair existing diagnostics across unchanged source spans and Git file renames. */
export function pairLocationObservations(
  baseline: SnapshotLocationObservations,
  target: SnapshotLocationObservations,
  changeSet: ChangeSet,
): {
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
} {
  const renames = renamedPaths(changeSet.files);
  const lineMaps = new Map<string, readonly UnchangedLineSpan[]>();
  const spansFor = (
    file: string,
    before: string,
    after: string,
  ): readonly UnchangedLineSpan[] => {
    let spans = lineMaps.get(file);
    if (spans === undefined) {
      spans = unchangedLineSpans(before, after);
      lineMaps.set(file, spans);
    }
    return spans;
  };
  const targetLocation = (
    location: SourceLocation,
    anchor: boolean,
  ): SourceLocation | undefined => {
    const targetPath = renames.get(location.file) ?? location.file;
    const unchangedPosition = { ...location, file: targetPath };
    const before = baseline.files[location.file];
    const after = target.files[targetPath];
    if (before !== undefined && before === after) return unchangedPosition;
    const fallback = anchor ? undefined : unchangedPosition;
    const startLine = location.startLine;
    if (before === undefined || after === undefined || startLine === undefined)
      return fallback;
    const oldEnd = anchor ? startLine : (location.endLine ?? startLine);
    // Every line in a multiline diagnostic must still belong to the same unchanged span.
    const span = spansFor(location.file, before, after).find(
      (range) =>
        range.baselineStart <= startLine &&
        oldEnd < range.baselineStart + range.count,
    );
    // Harmless edits may change a whole line while leaving the diagnostic itself identical.
    if (span === undefined) return fallback;
    const offset = span.targetStart - span.baselineStart;
    return {
      ...unchangedPosition,
      startLine: startLine + offset,
      ...(location.endLine === undefined
        ? {}
        : { endLine: location.endLine + offset }),
    };
  };
  return {
    baselineObservations: baseline.observations.map((observation) => {
      const location =
        observation.location === undefined
          ? undefined
          : targetLocation(observation.location, anchoredOpening(observation));
      return {
        ...observation,
        comparisonIdentity:
          anchoredOpening(observation) && location === undefined
            ? `unmapped-baseline:${comparisonIdentity(observation)}`
            : comparisonIdentity(observation, location),
      };
    }),
    targetObservations: target.observations.map((observation) => ({
      ...observation,
      comparisonIdentity: comparisonIdentity(observation),
    })),
  };
}
