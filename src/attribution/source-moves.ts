import { createHash } from "node:crypto";
import * as ts from "typescript";
import type { MetricEntitySpan } from "./entities.js";
import type { ChangeSet } from "../git/change-set.js";
import { entityIdentityPrefix } from "./source-identity.js";
import { compareCodeUnits } from "../core/compare.js";

export interface SourceMoveFile {
  readonly source: string;
  readonly entities: readonly MetricEntitySpan[];
  readonly policyIdentity: string;
}
interface Token {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
export interface SourceMoveEntity extends MetricEntitySpan {
  readonly tokens: readonly Token[];
}
export interface SourceMovePair {
  readonly baseline: SourceMoveEntity;
  readonly target: SourceMoveEntity;
  /** Modified same-location/rename continuations are suitable only for metric deltas. */
  readonly syntaxEqual: boolean;
}
export interface SourceMoveMap {
  readonly pairs: readonly SourceMovePair[];
  readonly unmatched: readonly SourceMoveEntity[];
  readonly ambiguous: readonly {
    baseline: readonly SourceMoveEntity[];
    target: readonly SourceMoveEntity[];
  }[];
  readonly diagnostics: readonly string[];
}
export const SOURCE_MOVE_LIMITS = Object.freeze({
  maxFiles: 128,
  maxBytes: 4 * 1024 * 1024,
  maxEntities: 10_000,
  maxTokens: 250_000,
  maxMilliseconds: 2_000,
});

type SourceMoveLimits = Record<keyof typeof SOURCE_MOVE_LIMITS, number>;
type SelectedFiles = [string, SourceMoveFile][];
type Entity = MetricEntitySpan["entity"];

interface CollectState {
  readonly limits: SourceMoveLimits;
  readonly started: number;
  readonly signal: AbortSignal | undefined;
  tokenCount: number;
  entityTokenCount: number;
  readonly keys: Map<SourceMoveEntity, string>;
  readonly policies: Map<SourceMoveEntity, string>;
}

interface Pairing {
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

/** Maps each renamed file's previous path to its new path. */
export function renamedPaths(files: ChangeSet["files"]): Map<string, string> {
  const renames = new Map<string, string>();
  for (const file of files.values()) {
    if (file.status === "renamed" && file.previousPath !== undefined)
      renames.set(file.previousPath, file.path);
  }
  return renames;
}

function emptyMap(reason: string): SourceMoveMap {
  return { pairs: [], unmatched: [], ambiguous: [], diagnostics: [reason] };
}

function changedPaths(changes: ChangeSet["files"]): {
  readonly before: Set<string>;
  readonly after: Set<string>;
} {
  const before = new Set<string>();
  const after = new Set<string>();
  for (const file of changes.values()) {
    if (file.status !== "added") before.add(file.previousPath ?? file.path);
    if (file.status !== "deleted") after.add(file.path);
  }
  return { before, after };
}

function selectedFiles(
  files: Readonly<Record<string, SourceMoveFile>>,
  paths: ReadonlySet<string>,
): SelectedFiles {
  return Object.entries(files)
    .filter(([file]) => paths.has(file))
    .sort(([a], [b]) => compareCodeUnits(a, b));
}

function exceedsInputBudget(
  files: SelectedFiles,
  limits: SourceMoveLimits,
): boolean {
  return (
    files.length > limits.maxFiles ||
    files.reduce((sum, [, file]) => sum + Buffer.byteLength(file.source), 0) >
      limits.maxBytes ||
    files.reduce((sum, [, file]) => sum + file.entities.length, 0) >
      limits.maxEntities
  );
}

function payload(entity: Entity): string {
  return entity.identity.slice(
    entityIdentityPrefix(entity.kind, entity.file).length,
  );
}

function family(entity: Entity): string {
  const member = payload(entity).replace(/^occurrence=[0-9]+\//u, "");
  return member === `${entity.kind}=${encodeURIComponent(entity.name)}`
    ? entity.name
    : member;
}

function assertWithinTime(state: CollectState): void {
  if (performance.now() - state.started > state.limits.maxMilliseconds)
    throw new RangeError("budget");
}

function parseSource(file: string, source: string): ts.SourceFile {
  // Directive comments can alter analysis; arbitrary comments cannot establish equivalence.
  if (/\b(?:eslint|@ts-|@jsx|istanbul|c8\s+ignore)/u.test(source))
    // Dropping a file would also erase retained occurrences, allowing a copy
    // to consume their baseline. Decline the whole optional match instead.
    throw new SyntaxError("unsupported directive context");
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  if (
    (parsed as ts.SourceFile & { parseDiagnostics: readonly unknown[] })
      .parseDiagnostics.length > 0
  )
    throw new SyntaxError("parse");
  return parsed;
}

function leadingDirectives(parsed: ts.SourceFile): string[] {
  const directives: string[] = [];
  for (const statement of parsed.statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      break;
    directives.push(statement.expression.getText(parsed));
  }
  return directives;
}

function sourceTokens(parsed: ts.SourceFile, state: CollectState): Token[] {
  const tokens: Token[] = [];
  const visit = (node: ts.Node): void => {
    assertWithinTime(state);
    const children = node.getChildren(parsed);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    if (
      node.kind === ts.SyntaxKind.EndOfFileToken ||
      node.kind === ts.SyntaxKind.SyntaxList
    )
      return;
    tokens.push({
      start: node.getStart(parsed),
      end: node.getEnd(),
      text: `${node.kind}:${node.getText(parsed)}`,
    });
    if (++state.tokenCount > state.limits.maxTokens)
      throw new RangeError("budget");
  };
  visit(parsed);
  return tokens;
}

function spanTokens(
  tokens: readonly Token[],
  span: MetricEntitySpan,
  state: CollectState,
): Token[] {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (tokens[middle]!.start < span.startOffset) low = middle + 1;
    else high = middle;
  }
  const selected: Token[] = [];
  for (
    let index = low;
    index < tokens.length && tokens[index]!.end <= span.endOffset;
    index++
  ) {
    if (++state.entityTokenCount > state.limits.maxTokens)
      throw new RangeError("budget");
    selected.push(tokens[index]!);
  }
  return selected;
}

function collectFile(
  file: string,
  value: SourceMoveFile,
  state: CollectState,
): SourceMoveEntity[] {
  state.signal?.throwIfAborted();
  assertWithinTime(state);
  const parsed = parseSource(file, value.source);
  const directives = leadingDirectives(parsed);
  const tokens = sourceTokens(parsed, state);
  return value.entities.map((span) => {
    state.signal?.throwIfAborted();
    assertWithinTime(state);
    const entity = { ...span, tokens: spanTokens(tokens, span, state) };
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          span.entity.kind,
          family(span.entity),
          directives,
          entity.tokens.map((token) => token.text),
        ]),
      )
      .digest("hex");
    state.keys.set(entity, key);
    state.policies.set(entity, value.policyIdentity);
    return entity;
  });
}

function collectEntities(
  files: SelectedFiles,
  state: CollectState,
): SourceMoveEntity[] {
  return files.flatMap(([file, value]) => collectFile(file, value, state));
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
function pairUniqueSiblings(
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
function pairContinuations(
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

function pairBySyntax(
  pairing: Pairing,
  baseline: readonly SourceMoveEntity[],
  target: readonly SourceMoveEntity[],
): SourceMoveMap["ambiguous"][number][] {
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
  const ambiguous: SourceMoveMap["ambiguous"][number][] = [];
  for (const group of groups.values()) {
    if (group.baseline.length === 1 && group.target.length === 1)
      addPair(pairing, group.baseline[0]!, group.target[0]!);
    else if (group.baseline.length > 0 && group.target.length > 0)
      ambiguous.push(group);
  }
  return ambiguous;
}

/** Pure, bounded matching over selected, immutable captured sources only. */
export function buildSourceMoveMap(input: {
  readonly baseline: Readonly<Record<string, SourceMoveFile>>;
  readonly target: Readonly<Record<string, SourceMoveFile>>;
  readonly changes: ChangeSet["files"];
  readonly limits?: Partial<Record<keyof typeof SOURCE_MOVE_LIMITS, number>>;
  readonly signal?: AbortSignal;
}): SourceMoveMap {
  input.signal?.throwIfAborted();
  const limits: SourceMoveLimits = { ...SOURCE_MOVE_LIMITS, ...input.limits };
  const started = performance.now();
  const paths = changedPaths(input.changes);
  const renames = renamedPaths(input.changes);
  const before = selectedFiles(input.baseline, paths.before);
  const after = selectedFiles(input.target, paths.after);
  if (exceedsInputBudget([...before, ...after], limits))
    return emptyMap("SOURCE_MOVE_BUDGET_EXCEEDED");
  const state: CollectState = {
    limits,
    started,
    signal: input.signal,
    tokenCount: 0,
    entityTokenCount: 0,
    keys: new Map(),
    policies: new Map(),
  };
  let baseline: SourceMoveEntity[], target: SourceMoveEntity[];
  try {
    baseline = collectEntities(before, state);
    target = collectEntities(after, state);
  } catch (error) {
    input.signal?.throwIfAborted();
    return emptyMap(
      error instanceof RangeError
        ? "SOURCE_MOVE_BUDGET_EXCEEDED"
        : "SOURCE_MOVE_PARSE_UNSUPPORTED",
    );
  }
  const pairing: Pairing = {
    keys: state.keys,
    policies: state.policies,
    renames,
    pairs: [],
    usedBefore: new Set(),
    usedAfter: new Set(),
  };
  pairUniqueSiblings(pairing, baseline, target);
  pairContinuations(pairing, baseline, target);
  const ambiguous = pairBySyntax(pairing, baseline, target);
  const matchedTargets = new Set(pairing.pairs.map((pair) => pair.target));
  return {
    pairs: pairing.pairs,
    unmatched: target.filter((entity) => !matchedTargets.has(entity)),
    ambiguous,
    diagnostics: [],
  };
}
