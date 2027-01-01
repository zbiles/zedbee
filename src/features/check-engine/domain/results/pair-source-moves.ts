import { defined } from "../../../../shared/defined.js";
import { sha256Hex } from "../../../../shared/sha256.js";
import type {
  Observation,
  SourceLocation,
} from "../../../../core/findings/types.js";
import type { SourceMovePair } from "../../../../core/findings/attribution/move-pairing.js";
import type { SourceMoveMap } from "../../../../core/findings/attribution/source-moves.js";

/** Canonical target fields must all move together for metric fingerprint lookup. */
export function pairSourceMoveMetrics(
  baseline: readonly Observation[],
  target: readonly Observation[],
  moves: SourceMoveMap,
): readonly Observation[] {
  const pairs = new Map(
    moves.pairs.map((pair) => [pair.baseline.entity.identity, pair]),
  );
  const targets = new Map(
    target
      .filter((observation) => observation.entity !== undefined)
      .map((observation) => [observation.identity, observation]),
  );
  return baseline.map((observation) => {
    const pair =
      observation.entity === undefined
        ? undefined
        : pairs.get(observation.identity);
    const next =
      pair === undefined ? undefined : targets.get(pair.target.entity.identity);
    return next === undefined
      ? observation
      : {
          ...observation,
          identity: next.identity,
          ...defined({ entity: next.entity, location: next.location }),
        };
  });
}

function offset(
  source: string,
  line: number | undefined,
  column: number | undefined,
): number | undefined {
  if (line === undefined || column === undefined) return undefined;
  let start = 0;
  for (let current = 1; current < line; current++) {
    start = source.indexOf("\n", start);
    if (start < 0) return undefined;
    start++;
  }
  return start + column - 1;
}

function position(source: string, value: number) {
  let line = 1;
  let lineStart = 0;
  for (
    let index = source.indexOf("\n");
    index !== -1 && index < value;
    index = source.indexOf("\n", index + 1)
  ) {
    line += 1;
    lineStart = index + 1;
  }
  return { line, column: value - lineStart + 1 };
}

function mappedLocation(
  location: SourceLocation,
  pair: SourceMovePair,
  before: string,
  after: string,
): SourceLocation | undefined {
  const start = offset(before, location.startLine, location.startColumn);
  const end = offset(
    before,
    location.endLine ?? location.startLine,
    location.endColumn ?? location.startColumn,
  );
  if (start === undefined || end === undefined) return undefined;
  const map = (value: number, ending: boolean) => {
    const index = pair.baseline.tokens.findIndex(
      (token) =>
        token.start <= value &&
        (ending ? value <= token.end : value < token.end),
    );
    const old = pair.baseline.tokens[index],
      next = pair.target.tokens[index];
    return old === undefined || next === undefined
      ? undefined
      : next.start + value - old.start;
  };
  const nextStart = map(start, false),
    nextEnd = map(end, true);
  if (nextStart === undefined || nextEnd === undefined) return undefined;
  const a = position(after, nextStart),
    b = position(after, nextEnd);
  return {
    file: pair.target.entity.file,
    startLine: a.line,
    startColumn: a.column,
    ...(location.endLine === undefined ? {} : { endLine: b.line }),
    ...(location.endColumn === undefined ? {} : { endColumn: b.column }),
  };
}

interface ObservationPair {
  readonly baseline: readonly Observation[];
  readonly target: readonly Observation[];
}

/** The smallest moved piece of code that holds this whole problem. */
function movedCodeAround(
  { file, startLine, endLine = startLine }: SourceLocation,
  moves: SourceMoveMap,
): SourceMovePair | undefined {
  if (startLine === undefined || endLine === undefined) return undefined;
  const length = ({ baseline }: SourceMovePair) =>
    baseline.endOffset - baseline.startOffset;
  return moves.pairs
    .filter(
      ({ syntaxEqual, baseline: { entity } }) =>
        syntaxEqual &&
        entity.file === file &&
        entity.startLine <= startLine &&
        entity.endLine >= endLine,
    )
    .sort((a, b) => length(a) - length(b))[0];
}

/**
 * Pairs old problems whose code moved without changing. Problems in any other
 * code are left over, still to be paired by where they are.
 */
export function pairSourceMoveLocations(
  { baseline, target }: ObservationPair,
  moves: SourceMoveMap,
  files: {
    readonly baseline: Readonly<Record<string, string>>;
    readonly target: Readonly<Record<string, string>>;
  },
): { readonly moved: ObservationPair; readonly left: ObservationPair } {
  const identity = (
    { rule, severity, comparisonIdentity, message }: Observation,
    location: SourceLocation | undefined,
  ) =>
    sha256Hex(
      JSON.stringify([rule, severity, location, comparisonIdentity ?? message]),
    );
  const unclaimed = new Map<string, Observation[]>();
  for (const observation of target) {
    const key = identity(observation, observation.location);
    unclaimed.set(key, [...(unclaimed.get(key) ?? []), observation]);
  }
  const moved = { baseline: [] as Observation[], target: [] as Observation[] };
  const left: Observation[] = [];
  for (const observation of baseline) {
    const { location } = observation;
    const pair = location && movedCodeAround(location, moves);
    const before = location && files.baseline[location.file];
    const after = pair && files.target[pair.target.entity.file];
    const place =
      pair === undefined || before === undefined || after === undefined
        ? undefined
        : mappedLocation(location!, pair, before, after);
    const comparisonIdentity = place && identity(observation, place);
    const next = comparisonIdentity && unclaimed.get(comparisonIdentity)?.pop();
    if (!next) left.push(observation);
    else {
      moved.baseline.push({ ...observation, comparisonIdentity });
      moved.target.push({ ...next, comparisonIdentity });
    }
  }
  return {
    moved,
    left: { baseline: left, target: [...unclaimed.values()].flat() },
  };
}
