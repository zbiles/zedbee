import { createHash } from "node:crypto";
import type { Observation } from "../../findings/types.js";
import type { ChangeSet } from "../../git/change-set.js";
import type { CheckObservationSet } from "../contract/adapter.js";
import {
  fileContinuity,
  previousOrdinal,
  type FileContinuity,
} from "./file-continuity.js";
import { cloneObservations } from "./normalize-clone.js";
import { tokenSpan, type TokenSpan } from "./token-span.js";
import type {
  NormalizedCloneFragment,
  NormalizedDuplicationReport,
} from "./types.js";
import type { DuplicationSourceIndex, SourceToken } from "./source-tokens.js";

function signature(tokens: readonly SourceToken[]): string {
  return JSON.stringify(tokens.map(({ kind, text }) => [kind, text]));
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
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

/** One side's clones and the tokenized sources they were found in. */
export interface CloneSide {
  readonly report: NormalizedDuplicationReport;
  readonly sources: DuplicationSourceIndex;
}

export interface CloneComparisonOptions {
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
  const used = new Set<number>();
  const oldOutput: Observation[] = baselineOver ? [...old] : [];
  const newOutput: Observation[] = [];
  for (const item of occurrences(target.report)) {
    const index = pairedIndex(
      comparison,
      item.location as NormalizedCloneFragment,
      used,
    );
    if (index === undefined) {
      newOutput.push({
        ...item,
        comparisonIdentity: `dup-target:${sha256Hex(item.identity)}`,
      });
      continue;
    }
    used.add(index);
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
