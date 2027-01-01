import { sha256Hex } from "../../../shared/sha256.js";
import type { Observation } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import type { CheckObservationSet } from "../../../core/checks/contract/adapter.js";
import {
  fileContinuity,
  previousOrdinal,
  type FileContinuity,
} from "./file-continuity.js";
import { editedCopy, tokenRuns, type OldCopy } from "./edited-clones.js";
import type { LineRun } from "../../../shared/line-runs.js";
import { cloneObservations } from "./normalize-clone.js";
import { tokenSpan, type TokenSpan } from "./token-span.js";
import type {
  NormalizedCloneFragment,
  NormalizedDuplicationReport,
} from "../contract/types.js";
import type { DuplicationSourceIndex, SourceToken } from "./source-tokens.js";

function signature(tokens: readonly SourceToken[]): string {
  return JSON.stringify(tokens.map(({ kind, text }) => [kind, text]));
}

function occurrences(report: NormalizedDuplicationReport): Observation[] {
  const unique = new Map<string, Observation>();
  for (const observation of cloneObservations(
    { ...report, percentage: 100 },
    0,
  )) {
    const loc = observation.location as NormalizedCloneFragment;
    const key = JSON.stringify([
      loc.file,
      loc.startOffset ?? loc.startLine,
      loc.endOffset ?? loc.endLine,
    ]);
    if (!unique.has(key)) unique.set(key, observation);
  }
  return [...unique.values()];
}

function pairingKey(
  file: string,
  tokens: readonly SourceToken[],
  ordinal: number,
): string {
  return JSON.stringify([JSON.stringify([file, signature(tokens)]), ordinal]);
}

function baselineOrdinals(
  old: readonly Observation[],
  baselineSources: DuplicationSourceIndex,
): Map<string, number> {
  const ordinals = new Map<string, number>();
  old.forEach((item, index) => {
    const loc = item.location as NormalizedCloneFragment;
    const found = tokenSpan(loc, baselineSources);
    if (found === undefined) return;
    ordinals.set(pairingKey(loc.file, found.tokens, found.start), index);
  });
  return ordinals;
}

interface Comparison {
  readonly targetSources: DuplicationSourceIndex;
  readonly changes: ChangeSet;
  readonly mode: string;
  readonly canPair: boolean;
  readonly continuity: ReadonlyMap<string, FileContinuity>;
  readonly oldOrdinals: ReadonlyMap<string, number>;
  readonly previousPath: (file: string) => string;
}

function mayPair(
  comparison: Comparison,
  loc: NormalizedCloneFragment,
  found: TokenSpan,
): boolean {
  if (comparison.continuity.get(loc.file)?.equal === true) return true;
  const changed = comparison.changes.files.get(loc.file);
  const hasLineEvidence =
    changed === undefined || changed.addedRanges.length > 0;
  return (
    comparison.mode === "mild" &&
    hasLineEvidence &&
    !found.tokens.some(({ line }) =>
      comparison.changes.containsAddedLine(loc.file, line),
    )
  );
}

function pairedIndex(
  comparison: Comparison,
  loc: NormalizedCloneFragment,
  used: ReadonlySet<number>,
): number | undefined {
  if (!comparison.canPair) return undefined;
  const found = tokenSpan(loc, comparison.targetSources);
  if (found === undefined || !mayPair(comparison, loc, found)) return undefined;
  const oldOrdinal = previousOrdinal(
    comparison.continuity.get(loc.file),
    found.start,
    found.tokens.length,
  );
  if (oldOrdinal === undefined) return undefined;
  const index = comparison.oldOrdinals.get(
    pairingKey(comparison.previousPath(loc.file), found.tokens, oldOrdinal),
  );
  return index === undefined || used.has(index) ? undefined : index;
}

/** The old copies in each file, with the code they hold. */
function copiesByFile(
  old: readonly Observation[],
  sources: DuplicationSourceIndex,
): ReadonlyMap<string, readonly OldCopy[]> {
  const copies = new Map<string, OldCopy[]>();
  old.forEach((item, index) => {
    const loc = item.location as NormalizedCloneFragment;
    const span = tokenSpan(loc, sources);
    if (span === undefined) return;
    copies.set(loc.file, [...(copies.get(loc.file) ?? []), { ...span, index }]);
  });
  return copies;
}

type FindOldCopy = (
  location: NormalizedCloneFragment,
  used: ReadonlySet<number>,
) => number | undefined;

/** Finds the old copies that edited ones came from. */
function editedCopies(
  { canPair, mode, targetSources, previousPath }: Comparison,
  old: readonly Observation[],
  baselineSources: DuplicationSourceIndex,
): FindOldCopy {
  if (!canPair || mode !== "mild") return () => undefined;
  const copies = copiesByFile(old, baselineSources);
  const runsByFile = new Map<string, readonly LineRun[]>();
  return (location, used) => {
    const found = tokenSpan(location, targetSources);
    const file = previousPath(location.file);
    const left = copies.get(file)?.filter(({ index }) => !used.has(index));
    if (found === undefined || left === undefined || left.length === 0)
      return undefined;
    const runs =
      runsByFile.get(location.file) ??
      tokenRuns(
        baselineSources.get(file)!.tokens,
        targetSources.get(location.file)!.tokens,
      );
    runsByFile.set(location.file, runs);
    return editedCopy(runs, left, found)?.index;
  };
}

/** The old copy that each current one was, where there is one. */
function pairOccurrences(
  comparison: Comparison,
  current: readonly Observation[],
  old: readonly Observation[],
  baselineSources: DuplicationSourceIndex,
): ReadonlyMap<Observation, number> {
  const pairs = new Map<Observation, number>();
  const used = new Set<number>();
  const untouched: FindOldCopy = (location, taken) =>
    pairedIndex(comparison, location, taken);
  const edited = editedCopies(comparison, old, baselineSources);
  // Untouched copies claim their old ones before edited copies may.
  for (const find of [untouched, edited]) {
    for (const item of current) {
      if (pairs.has(item)) continue;
      const index = find(item.location as NormalizedCloneFragment, used);
      if (index === undefined) continue;
      used.add(index);
      pairs.set(item, index);
    }
  }
  return pairs;
}

/** One side's clones and the tokenized sources they were found in. */
interface CloneSide {
  readonly report: NormalizedDuplicationReport;
  readonly sources: DuplicationSourceIndex;
}

interface CloneComparisonOptions {
  readonly baseline: CloneSide;
  readonly target: CloneSide;
  readonly changes: ChangeSet;
  readonly threshold: number;
  readonly mode?: string;
}

function createComparison(
  options: CloneComparisonOptions,
  old: readonly Observation[],
  baselineOver: boolean,
): Comparison {
  const { baseline, target, changes, mode = "mild" } = options;
  const previousPath = (file: string): string =>
    changes.files.get(file)?.previousPath ?? file;
  const continuity = fileContinuity(
    target.sources,
    baseline.sources,
    previousPath,
    mode,
  );
  const unchanged =
    target.sources.size === baseline.sources.size &&
    [...target.sources.keys()].every(
      (file) => continuity.get(file)?.equal === true,
    );
  return {
    targetSources: target.sources,
    changes,
    mode,
    canPair: baselineOver || unchanged,
    continuity,
    oldOrdinals: baselineOrdinals(old, baseline.sources),
    previousPath,
  };
}

export function compareCloneOccurrences(
  options: CloneComparisonOptions,
): Pick<CheckObservationSet, "baselineObservations" | "targetObservations"> {
  const { baseline, target, threshold } = options;
  if (target.report.percentage <= threshold)
    return { baselineObservations: [], targetObservations: [] };
  const old = occurrences(baseline.report);
  const baselineOver = baseline.report.percentage > threshold;
  const comparison = createComparison(options, old, baselineOver);
  const current = occurrences(target.report);
  const pairs = pairOccurrences(comparison, current, old, baseline.sources);
  const oldOutput: Observation[] = baselineOver ? [...old] : [];
  const newOutput: Observation[] = [];
  for (const item of current) {
    const index = pairs.get(item);
    if (index === undefined) {
      newOutput.push({
        ...item,
        comparisonIdentity: `dup-target:${sha256Hex(item.identity)}`,
      });
      continue;
    }
    const key = `dup-occurrence:${sha256Hex(
      JSON.stringify([index, old[index]!.identity]),
    )}`;
    const pairedOld = { ...old[index]!, comparisonIdentity: key };
    if (baselineOver) oldOutput[index] = pairedOld;
    else oldOutput.push(pairedOld);
    newOutput.push({ ...item, comparisonIdentity: key });
  }
  return { baselineObservations: oldOutput, targetObservations: newOutput };
}
