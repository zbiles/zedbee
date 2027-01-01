import { sha256Hex } from "../../../shared/sha256.js";
import { lineRuns, type LineRun } from "../../../shared/line-runs.js";
import { defined } from "../../../shared/defined.js";
import { currentLine, followCode } from "./edited-code.js";
import type { Observation, SourceLocation } from "../types.js";
import type { ChangeSet } from "../../git/change-set.js";
import { SOURCE_PLACEHOLDER } from "../diagnostic-redaction.js";
import { renamedPaths } from "./renamed-paths.js";

export interface SnapshotLocationObservations {
  readonly observations: readonly Observation[];
  readonly files: Readonly<Record<string, string>>;
}

function anchoredOpening(observation: Observation): boolean {
  return observation.rule === "jsx-a11y/no-noninteractive-element-interactions";
}

/** A sentence with names can change with every edit, such as a list of them. */
function fixedMessage({ message }: Observation): string | null {
  return message.includes(SOURCE_PLACEHOLDER) ? null : message;
}

/** The problem by exactly where it is. */
function placeIdentity(
  observation: Observation,
  location = observation.location,
): string {
  return sha256Hex(
    JSON.stringify([
      observation.rule,
      location?.file,
      location?.startLine,
      location?.startColumn,
      anchoredOpening(observation) ? null : location?.endLine,
      anchoredOpening(observation) ? null : location?.endColumn,
      observation.comparisonIdentity ?? fixedMessage(observation),
    ]),
  );
}

function comparisonIdentity(
  observation: Observation,
  location = observation.location,
): string {
  const place = placeIdentity(observation, location);
  return observation.amount === undefined
    ? place
    : `${place}:${observation.amount}`;
}

/** The problem by where it starts, since an edit inside it can move its end. */
function startIdentity(
  observation: Observation,
  { file, startLine, startColumn }: SourceLocation,
): string {
  return JSON.stringify([
    observation.rule,
    file,
    startLine,
    startColumn,
    observation.comparisonIdentity ?? fixedMessage(observation),
  ]);
}

/** True unless the new problem is a worse one, such as a longer function. */
function isNoWorse(old: Observation, next: Observation): boolean {
  return (next.amount ?? 0) <= (old.amount ?? 0);
}

/** Target observations that no baseline observation has claimed yet. */
class Unclaimed {
  private readonly byStart = new Map<string, Observation[]>();

  constructor(targets: readonly Observation[]) {
    for (const target of targets) {
      if (target.location === undefined) continue;
      const start = startIdentity(target, target.location);
      const sameStart = this.byStart.get(start) ?? [];
      sameStart.push(target);
      this.byStart.set(start, sameStart);
    }
  }

  /** Claims the observation at this place, which may end somewhere else now. */
  claim(
    observation: Observation,
    location: SourceLocation,
    sameEnd: boolean,
  ): string | undefined {
    const sameStart = this.byStart.get(startIdentity(observation, location));
    if (sameStart === undefined) return undefined;
    const place = placeIdentity(observation, location);
    const index = sameStart.findIndex(
      (target) =>
        isNoWorse(observation, target) &&
        (!sameEnd || placeIdentity(target) === place),
    );
    return index < 0
      ? undefined
      : comparisonIdentity(sameStart.splice(index, 1)[0]!);
  }
}

interface OldCode {
  /** The same columns on the line that took the old one's place. */
  readonly samePlace: SourceLocation | undefined;
  /** Where the code that the problem starts at is now. */
  readonly sameCode: SourceLocation | undefined;
}

/** How a file changed, kept because it can have many problems. */
interface Versions {
  readonly runs: readonly LineRun[];
  readonly follow: ReturnType<typeof followCode>;
}

function compareVersions(before: string, after: string): Versions {
  const runs = lineRuns(before, after);
  return { runs, follow: followCode(before, after, runs) };
}

/** Where a problem is now, in a file whose text changed. */
function findInEditedFile(
  unmoved: SourceLocation & { readonly startLine: number },
  { runs, follow }: Versions,
  anchored: boolean,
): OldCode {
  const { startLine, startColumn, endLine } = unmoved;
  const start = currentLine(runs, startLine, anchored);
  const end =
    endLine === undefined || anchored ? endLine : currentLine(runs, endLine);
  const lostEnd = endLine !== undefined && end === undefined;
  const followed =
    anchored || startColumn === undefined
      ? undefined
      : follow({ startLine, startColumn });
  return {
    samePlace:
      start === undefined || lostEnd
        ? undefined
        : { ...unmoved, startLine: start, ...defined({ endLine: end }) },
    sameCode: followed && { ...unmoved, ...followed },
  };
}

/** Finds where old problems are in the new version of their files. */
function oldCodeLocator(
  baselineFiles: Readonly<Record<string, string>>,
  targetFiles: Readonly<Record<string, string>>,
  changeSet: ChangeSet,
): (observation: Observation) => OldCode {
  const renames = renamedPaths(changeSet.files);
  const compared = new Map<string, Versions>();
  return (observation) => {
    const { location } = observation;
    if (location === undefined)
      return { samePlace: undefined, sameCode: undefined };
    const anchored = anchoredOpening(observation);
    const file = renames.get(location.file) ?? location.file;
    const unmoved = { ...location, file };
    const before = baselineFiles[location.file];
    const after = targetFiles[file];
    const { startLine } = location;
    if (before !== undefined && before === after)
      return { samePlace: unmoved, sameCode: unmoved };
    if (before === undefined || after === undefined || startLine === undefined)
      return {
        samePlace: anchored ? undefined : unmoved,
        sameCode: undefined,
      };
    const versions =
      compared.get(location.file) ?? compareVersions(before, after);
    compared.set(location.file, versions);
    return findInEditedFile({ ...unmoved, startLine }, versions, anchored);
  };
}

/**
 * Pairs old problems with the same problems in the new version. Each new one
 * pairs once, so an extra one still counts as new.
 */
export function pairLocationObservations(
  baseline: SnapshotLocationObservations,
  target: SnapshotLocationObservations,
  changeSet: ChangeSet,
): {
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
} {
  const locate = oldCodeLocator(baseline.files, target.files, changeSet);
  const unclaimed = new Unclaimed(target.observations);
  const old = baseline.observations.map((observation) => ({
    observation,
    ...locate(observation),
  }));
  const claimed = new Map<Observation, string>();
  const claimAll = (at: keyof OldCode, sameEnd: boolean): void => {
    for (const { observation, [at]: location } of old) {
      if (location === undefined || claimed.has(observation)) continue;
      const identity = unclaimed.claim(observation, location, sameEnd);
      if (identity !== undefined) claimed.set(observation, identity);
    }
  };
  claimAll("sameCode", true);
  claimAll("sameCode", false);
  // Code that was replaced outright still pairs with what took its place.
  claimAll("samePlace", true);
  return {
    baselineObservations: old.map(({ observation, samePlace }) => ({
      ...observation,
      comparisonIdentity:
        claimed.get(observation) ??
        (observation.location !== undefined && samePlace === undefined
          ? `unmapped-baseline:${comparisonIdentity(observation)}`
          : comparisonIdentity(observation, samePlace)),
    })),
    targetObservations: target.observations.map((observation) => ({
      ...observation,
      comparisonIdentity: comparisonIdentity(observation),
    })),
  };
}
