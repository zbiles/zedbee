import {
  similarity,
  type LineCounts,
} from "../../../shared/line-similarity.js";
import type { Entity, SourceMoveEntity } from "./move-entities.js";
import { family, payload } from "./source-identity.js";

export interface SourceMovePair {
  readonly baseline: SourceMoveEntity;
  readonly target: SourceMoveEntity;
  /** Modified same-location/rename continuations are suitable only for metric deltas. */
  readonly syntaxEqual: boolean;
}

export interface Pairing {
  readonly keys: ReadonlyMap<SourceMoveEntity, string>;
  readonly policies: ReadonlyMap<SourceMoveEntity, string>;
  readonly renames: ReadonlyMap<string, string>;
  readonly pairs: SourceMovePair[];
  readonly usedBefore: Set<SourceMoveEntity>;
  readonly usedAfter: Set<SourceMoveEntity>;
}

interface SideGroup {
  baseline: SourceMoveEntity[];
  target: SourceMoveEntity[];
}

function addPair(
  pairing: Pairing,
  old: SourceMoveEntity,
  next: SourceMoveEntity,
): void {
  pairing.usedBefore.add(old);
  pairing.usedAfter.add(next);
  if (pairing.policies.get(old) === pairing.policies.get(next))
    pairing.pairs.push({
      baseline: old,
      target: next,
      syntaxEqual: pairing.keys.get(old) === pairing.keys.get(next),
    });
}

/** The entity's path in the target snapshot; baseline paths follow renames. */
function currentFile(
  renames: ReadonlyMap<string, string>,
  entity: Entity,
  old: boolean,
): string {
  return old ? (renames.get(entity.file) ?? entity.file) : entity.file;
}

function familyCounts(
  entities: readonly SourceMoveEntity[],
  renames: ReadonlyMap<string, string>,
  old: boolean,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { entity } of entities) {
    const key = `${currentFile(renames, entity, old)}\0${family(entity)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function crowdedFamily(
  group: string,
  oldFamilies: ReadonlyMap<string, number>,
  newFamilies: ReadonlyMap<string, number>,
): boolean {
  return (
    (oldFamilies.get(group) ?? 0) >= 2 || (newFamilies.get(group) ?? 0) >= 2
  );
}

// A new same-named sibling can shift the occurrence ordinal. Prefer unique
// unchanged syntax within the same file and family before positional pairing.
export function pairUniqueSiblings(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
  target: readonly SourceMoveEntity[],
): void {
  const oldFamilies = familyCounts(baseline, pairing.renames, true);
  const newFamilies = familyCounts(target, pairing.renames, false);
  const matching = new Map<string, SideGroup>();
  for (const [side, entities] of [
    ["baseline", baseline],
    ["target", target],
  ] as const) {
    for (const item of entities) {
      const file = currentFile(
        pairing.renames,
        item.entity,
        side === "baseline",
      );
      const group = `${file}\0${family(item.entity)}`;
      if (!crowdedFamily(group, oldFamilies, newFamilies)) continue;
      const key = `${group}\0${pairing.keys.get(item)}`;
      const candidates = matching.get(key) ?? { baseline: [], target: [] };
      candidates[side].push(item);
      matching.set(key, candidates);
    }
  }
  for (const group of matching.values()) {
    if (group.baseline.length === 1 && group.target.length === 1)
      addPair(pairing, group.baseline[0]!, group.target[0]!);
  }
}

function continuationKey(
  renames: ReadonlyMap<string, string>,
  entity: Entity,
  old: boolean,
): string {
  return `${currentFile(renames, entity, old)}\0${payload(entity)}`;
}

function targetContinuations(
  pairing: Pairing,
  target: readonly SourceMoveEntity[],
): Map<string, SourceMoveEntity[]> {
  const continuations = new Map<string, SourceMoveEntity[]>();
  for (const entity of target) {
    if (pairing.usedAfter.has(entity)) continue;
    const key = continuationKey(pairing.renames, entity.entity, false);
    const group = continuations.get(key) ?? [];
    group.push(entity);
    continuations.set(key, group);
  }
  return continuations;
}

function retainedCounts(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entity of baseline) {
    if (pairing.usedBefore.has(entity)) continue;
    const key = continuationKey(pairing.renames, entity.entity, true);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// Reserve retained entities, even when modified or policy-incompatible: they cannot donate copies.
export function pairContinuations(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
  target: readonly SourceMoveEntity[],
): void {
  const continuations = targetContinuations(pairing, target);
  const oldCounts = retainedCounts(pairing, baseline);
  for (const entity of baseline) {
    if (pairing.usedBefore.has(entity)) continue;
    const key = continuationKey(pairing.renames, entity.entity, true);
    const candidates = continuations.get(key);
    if (oldCounts.get(key) === 1 && candidates?.length === 1)
      addPair(pairing, entity, candidates[0]!);
    else if (candidates !== undefined) {
      pairing.usedBefore.add(entity);
      for (const candidate of candidates) pairing.usedAfter.add(candidate);
    }
  }
}

export function pairBySyntax(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
  target: readonly SourceMoveEntity[],
): SideGroup[] {
  const groups = new Map<string, SideGroup>();
  for (const [side, entities, used] of [
    ["baseline", baseline, pairing.usedBefore],
    ["target", target, pairing.usedAfter],
  ] as const) {
    for (const entity of entities) {
      if (used.has(entity)) continue;
      const key = pairing.keys.get(entity)!;
      const group = groups.get(key) ?? { baseline: [], target: [] };
      group[side].push(entity);
      groups.set(key, group);
    }
  }
  const ambiguous: SideGroup[] = [];
  for (const group of groups.values()) {
    if (group.baseline.length === 1 && group.target.length === 1)
      addPair(pairing, group.baseline[0]!, group.target[0]!);
    else if (group.baseline.length > 0 && group.target.length > 0)
      ambiguous.push(group);
  }
  return ambiguous;
}

/** The item that scores highest above one half, unless two score the same. */
function clearBest<Item>(
  items: readonly Item[],
  score: (item: Item) => number,
): Item | undefined {
  let best: Item | undefined;
  let bestScore = 0.5;
  for (const item of items) {
    const value = score(item);
    if (value < bestScore || value <= 0.5) continue;
    best = value === bestScore ? undefined : item;
    bestScore = value;
  }
  return best;
}

/** Pairs functions of a renamed file that were given another name as well. */
export function pairRenamedEntities(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
  target: readonly SourceMoveEntity[],
): void {
  const lines = new Map<SourceMoveEntity, LineCounts>();
  const linesOf = (item: SourceMoveEntity): LineCounts => {
    const counts = lines.get(item) ?? item.lines();
    lines.set(item, counts);
    return counts;
  };
  for (const [previous, current] of pairing.renames) {
    const gone = baseline.filter(
      (old) => old.entity.file === previous && !pairing.usedBefore.has(old),
    );
    const appeared = target.filter(
      (next) => next.entity.file === current && !pairing.usedAfter.has(next),
    );
    const alike = (old: SourceMoveEntity, next: SourceMoveEntity): number =>
      old.entity.kind === next.entity.kind
        ? similarity(linesOf(old), linesOf(next))
        : 0;
    const pairs = appeared.flatMap((next) => {
      const old = clearBest(gone, (item) => alike(item, next));
      return old !== undefined &&
        clearBest(appeared, (item) => alike(old, item)) === next
        ? [{ old, next }]
        : [];
    });
    for (const { old, next } of pairs) addPair(pairing, old, next);
  }
}
