import {
  family,
  payload,
} from "../../../core/findings/attribution/source-identity.js";
import type { Observation } from "../../../core/findings/types.js";
import { similarity } from "../../../shared/line-similarity.js";
import { functionLines } from "./function-lines.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";
import { unchangedLineMap } from "./unchanged-lines.js";

/** An `@` and a position, as in `anonymous@0.3` or `object%400.3`. */
const POSITION = /(?:@|%40)\d/u;

interface Pair {
  readonly old: Observation;
  readonly next: Observation;
}

interface Candidate extends Pair {
  readonly similarity: number;
  readonly sameLine: boolean;
  readonly samePosition: boolean;
}

/** What an observation's same-named neighbors share, with the file. */
function sharedName({ identity, entity }: Observation): string | undefined {
  return entity && `${entity.file}:${family({ ...entity, identity })}`;
}

/**
 * Tells which functions only their position names. Functions with the same name
 * in the same place are numbered from the top, so their position names them too.
 * Members of inline classes have positions as well, but their own pairing.
 */
function positionNames(
  observations: readonly Observation[],
): (observation: Observation) => boolean {
  const repeated = new Set(
    observations
      .filter(({ identity }) => identity.includes(":occurrence="))
      .map(sharedName),
  );
  return (observation) => {
    const { identity, entity } = observation;
    return (
      entity !== undefined &&
      !identity.includes("class-scope=") &&
      (POSITION.test(payload({ ...entity, identity })) ||
        repeated.has(sharedName(observation)))
    );
  };
}

function bestFirst(left: Candidate, right: Candidate): number {
  return (
    right.similarity - left.similarity ||
    Number(right.sameLine) - Number(left.sameLine) ||
    Number(right.samePosition) - Number(left.samePosition)
  );
}

/** Takes the best remaining candidate until no function is left to pair. */
function takeBest(candidates: readonly Candidate[]): readonly Pair[] {
  const taken = new Set<Observation>();
  return candidates.toSorted(bestFirst).filter(({ old, next }) => {
    if (taken.has(old) || taken.has(next)) return false;
    taken.add(old).add(next);
    return true;
  });
}

function inFile(
  file: string,
  { files }: ComplexitySnapshot,
  observations: readonly Observation[],
): ComplexitySnapshot {
  return {
    files,
    observations: observations.filter(({ entity }) => entity?.file === file),
  };
}

/** Pairs the functions of one file by their code, then by where they are. */
function pairFile(
  baseline: ComplexitySnapshot,
  target: ComplexitySnapshot,
  file: string,
): readonly Pair[] {
  const moved = unchangedLineMap(
    baseline.files[file] ?? "",
    target.files[file] ?? "",
  );
  const linesBefore = functionLines(baseline);
  const linesAfter = functionLines(target);
  const targets = target.observations.map((next) => ({
    next,
    lines: linesAfter(next),
  }));
  return takeBest(
    baseline.observations.flatMap((old) => {
      const lines = linesBefore(old);
      const startLine = old.location?.startLine ?? 0;
      const currentLine = startLine + (moved(startLine, startLine) ?? NaN);
      return targets.flatMap(({ next, lines: nextLines }): Candidate[] => {
        if (old.entity?.kind !== next.entity?.kind) return [];
        const shared = similarity(lines, nextLines);
        const sameLine = next.location?.startLine === currentLine;
        const samePosition = old.identity === next.identity;
        return shared > 0.5 || sameLine || samePosition
          ? [{ old, next, similarity: shared, sameLine, samePosition }]
          : [];
      });
    }),
  );
}

/**
 * Matches functions without a name of their own, such as route handlers and
 * callbacks, or that share it with a neighbor. Their identity is their position
 * in the file, so adding one above another would otherwise compare each with its neighbor's old score.
 */
export function pairUnnamedFunctions(
  baseline: ComplexitySnapshot,
  paired: readonly Observation[],
  target: ComplexitySnapshot,
  isOverLimit: (observation: Observation) => boolean,
): readonly Observation[] {
  const isNamedByPosition = positionNames([...paired, ...target.observations]);
  const unnamed = target.observations.filter(isNamedByPosition);
  const files = new Set(
    unnamed.filter(isOverLimit).map(({ entity }) => entity!.file),
  );
  const pairs = new Map(
    [...files]
      .flatMap((file) =>
        pairFile(
          inFile(file, baseline, paired.filter(isNamedByPosition)),
          inFile(file, target, unnamed),
          file,
        ),
      )
      .map(({ old, next }) => [old, next]),
  );
  const current = new Set(unnamed.map(({ identity }) => identity));
  return paired.flatMap((observation) => {
    const next = pairs.get(observation);
    if (next?.entity !== undefined)
      return [{ ...observation, identity: next.identity, entity: next.entity }];
    // A function that is gone must not lend its score to what took its place.
    const replaced =
      files.has(observation.entity?.file ?? "") &&
      isNamedByPosition(observation) &&
      current.has(observation.identity);
    return replaced ? [] : [observation];
  });
}
