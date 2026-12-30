import { createHash } from "node:crypto";
import type { Observation } from "../../findings/types.js";
import type { ChangeSet } from "../../git/change-set.js";
import type { CheckObservationSet } from "../contract/adapter.js";
import { cloneObservations } from "./normalize-clone.js";
import type {
  NormalizedCloneFragment,
  NormalizedDuplicationReport,
} from "./types.js";
import type { DuplicationSourceIndex, SourceToken } from "./source-tokens.js";

function signature(tokens: readonly SourceToken[]): string {
  return JSON.stringify(tokens.map(({ kind, text }) => [kind, text]));
}
function sameToken(a: SourceToken, b: SourceToken): boolean {
  return a.kind === b.kind && a.text === b.text;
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

/** The fragment's tokens and the ordinal of its first token in the file. */
interface TokenSpan {
  readonly start: number;
  readonly tokens: readonly SourceToken[];
}

function lowerBound(
  tokens: readonly SourceToken[],
  predicate: (token: SourceToken) => boolean,
): number {
  let low = 0,
    high = tokens.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (predicate(tokens[mid]!)) high = mid;
    else low = mid + 1;
  }
  return low;
}

function span(
  location: NormalizedCloneFragment,
  source: DuplicationSourceIndex,
): TokenSpan | undefined {
  const entry = source.get(location.file);
  if (!entry?.valid) return undefined;
  const tokens = entry.tokens;
  const start = lowerBound(
    tokens,
    location.startOffset === undefined
      ? (token) => token.line >= location.startLine
      : (token) => token.start >= location.startOffset!,
  );
  const end = lowerBound(
    tokens,
    location.endOffset === undefined
      ? (token) => token.line > location.endLine
      : (token) => token.end > location.endOffset!,
  );
  return end > start ? { start, tokens: tokens.slice(start, end) } : undefined;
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
    const found = span(loc, baselineSources);
    if (found === undefined) return;
    ordinals.set(pairingKey(loc.file, found.tokens, found.start), index);
  });
  return ordinals;
}

/** How a valid target file lines up with its valid baseline file. */
interface FileContinuity {
  readonly prefix: number;
  readonly suffix: number;
  readonly nextLength: number;
  readonly priorLength: number;
  readonly equal: boolean;
}

function commonPrefix(
  next: readonly SourceToken[],
  prior: readonly SourceToken[],
): number {
  let prefix = 0;
  while (
    prefix < next.length &&
    prefix < prior.length &&
    sameToken(next[prefix]!, prior[prefix]!)
  )
    prefix++;
  return prefix;
}

function commonSuffix(
  next: readonly SourceToken[],
  prior: readonly SourceToken[],
  prefix: number,
): number {
  let suffix = 0;
  while (
    suffix < next.length - prefix &&
    suffix < prior.length - prefix &&
    sameToken(
      next[next.length - suffix - 1]!,
      prior[prior.length - suffix - 1]!,
    )
  )
    suffix++;
  return suffix;
}

function fileContinuity(
  targetSources: DuplicationSourceIndex,
  baselineSources: DuplicationSourceIndex,
  previousPath: (file: string) => string,
  mode: string,
): Map<string, FileContinuity> {
  const continuity = new Map<string, FileContinuity>();
  for (const [file, source] of targetSources) {
    const prior = baselineSources.get(previousPath(file));
    if (!source.valid || !prior?.valid) continue;
    const prefix = commonPrefix(source.tokens, prior.tokens);
    continuity.set(file, {
      prefix,
      suffix: commonSuffix(source.tokens, prior.tokens, prefix),
      nextLength: source.tokens.length,
      priorLength: prior.tokens.length,
      equal:
        mode === "mild"
          ? prefix === source.tokens.length && prefix === prior.tokens.length
          : source.text === prior.text,
    });
  }
  return continuity;
}

function previousOrdinal(
  mapping: FileContinuity | undefined,
  ordinal: number,
  length: number,
): number | undefined {
  if (mapping === undefined) return undefined;
  if (ordinal + length <= mapping.prefix) return ordinal;
  if (ordinal >= mapping.nextLength - mapping.suffix)
    return ordinal + mapping.priorLength - mapping.nextLength;
  return undefined;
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
  const found = span(loc, comparison.targetSources);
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

export function compareCloneOccurrences(
  baseline: NormalizedDuplicationReport,
  target: NormalizedDuplicationReport,
  baselineSources: DuplicationSourceIndex,
  targetSources: DuplicationSourceIndex,
  changes: ChangeSet,
  threshold: number,
  mode = "mild",
): Pick<CheckObservationSet, "baselineObservations" | "targetObservations"> {
  if (target.percentage <= threshold)
    return { baselineObservations: [], targetObservations: [] };
  const old = occurrences(baseline);
  const previousPath = (file: string): string =>
    changes.files.get(file)?.previousPath ?? file;
  const continuity = fileContinuity(
    targetSources,
    baselineSources,
    previousPath,
    mode,
  );
  const unchanged =
    targetSources.size === baselineSources.size &&
    [...targetSources.keys()].every(
      (file) => continuity.get(file)?.equal === true,
    );
  const baselineOver = baseline.percentage > threshold;
  const comparison: Comparison = {
    targetSources,
    changes,
    mode,
    canPair: baselineOver || unchanged,
    continuity,
    oldOrdinals: baselineOrdinals(old, baselineSources),
    previousPath,
  };
  const used = new Set<number>();
  const oldOutput: Observation[] = baselineOver ? [...old] : [];
  const newOutput: Observation[] = [];
  for (const item of occurrences(target)) {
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
