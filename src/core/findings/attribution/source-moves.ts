import { LIMITS } from "../../../shared/settings/limits.js";
import type { ChangeSet } from "../../git/change-set.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import {
  collectMoveEntities,
  type CollectState,
  type SelectedFiles,
  type SourceMoveEntity,
  type SourceMoveFile,
  type SourceMoveLimits,
} from "./move-entities.js";
import {
  pairBySyntax,
  pairContinuations,
  pairRenamedEntities,
  pairUniqueSiblings,
  type Pairing,
  type SourceMovePair,
} from "./move-pairing.js";
import { renamedPaths } from "./renamed-paths.js";

export interface SourceMoveMap {
  readonly pairs: readonly SourceMovePair[];
  readonly unmatched: readonly SourceMoveEntity[];
  readonly ambiguous: readonly {
    baseline: readonly SourceMoveEntity[];
    target: readonly SourceMoveEntity[];
  }[];
  readonly diagnostics: readonly string[];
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
    files.length > limits.files ||
    files.reduce((sum, [, file]) => sum + Buffer.byteLength(file.source), 0) >
      limits.totalBytes ||
    files.reduce((sum, [, file]) => sum + file.entities.length, 0) >
      limits.entities
  );
}

/** Pure, bounded matching over selected, immutable captured sources only. */
export function buildSourceMoveMap(input: {
  readonly baseline: Readonly<Record<string, SourceMoveFile>>;
  readonly target: Readonly<Record<string, SourceMoveFile>>;
  readonly changes: ChangeSet["files"];
  readonly limits?: Partial<Record<keyof typeof LIMITS.sourceMoves, number>>;
  readonly signal?: AbortSignal;
}): SourceMoveMap {
  input.signal?.throwIfAborted();
  const limits: SourceMoveLimits = { ...LIMITS.sourceMoves, ...input.limits };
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
    baseline = collectMoveEntities(before, state);
    target = collectMoveEntities(after, state);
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
  pairRenamedEntities(pairing, baseline, target);
  const matchedTargets = new Set(pairing.pairs.map((pair) => pair.target));
  return {
    pairs: pairing.pairs,
    unmatched: target.filter((entity) => !matchedTargets.has(entity)),
    ambiguous,
    diagnostics: [],
  };
}
