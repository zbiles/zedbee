import {
  analysisKey,
  analysisStore,
} from "../../../core/findings/analysis-reuse.js";
import type { Observation } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import { classMembers } from "./class-members.js";
import { pairClassScopes, remapScope } from "./class-scope-pairs.js";
import { anchorMembers } from "./member-anchors.js";
import { unchangedLineMap } from "./unchanged-lines.js";

const classMemberPairs = Symbol("complexity class member pairs");

export interface ComplexitySnapshot {
  readonly observations: readonly Observation[];
  readonly files: Readonly<Record<string, string>>;
}

/** Target entity identities by the baseline identity of the same class member. */
function pairFileMembers(
  file: string,
  before: string,
  after: string,
  changeSet: ChangeSet,
): ReadonlyMap<string, string> {
  const baseline = classMembers(before, file);
  const target = classMembers(after, file);
  if (baseline.length === 0 || target.length === 0) return new Map();
  const anchors = anchorMembers(
    baseline,
    target,
    unchangedLineMap(before, after),
    changeSet.files.get(file)?.addedRanges ?? [],
  );
  const scopePairs = pairClassScopes(baseline, target, anchors);
  const targetByPayload = new Map(
    target.map((member) => [member.payload, member]),
  );
  const identities = new Map<string, string>();
  for (const member of baseline) {
    const anchor = anchors.get(member);
    const candidate =
      anchor ?? targetByPayload.get(remapScope(member.payload, scopePairs));
    if (
      candidate !== undefined &&
      (anchor !== undefined ||
        member.scopes.every((scope) => scopePairs.has(scope))) &&
      member.span.entity.kind === candidate.span.entity.kind &&
      member.span.entity.name === candidate.span.entity.name
    )
      identities.set(
        member.span.entity.identity,
        candidate.span.entity.identity,
      );
  }
  return identities;
}

function reusedFileMembers(
  file: string,
  before: string,
  after: string,
  changeSet: ChangeSet,
): ReadonlyMap<string, string> {
  const ranges = (changeSet.files.get(file)?.addedRanges ?? []).map(
    ({ start, end }) => [start, end],
  );
  const store = analysisStore<ReadonlyMap<string, string>>(classMemberPairs);
  const key =
    store === undefined
      ? undefined
      : analysisKey([file, before, after, ranges]);
  const retained = key === undefined ? undefined : store?.get(key);
  if (retained !== undefined) return retained;
  const identities = pairFileMembers(file, before, after, changeSet);
  if (key !== undefined) store?.set(key, identities, identities.size * 512);
  return identities;
}

/** Pair class-scoped baseline metrics to canonical target entities before delta attribution. */
export function pairClassMetricObservations(
  baseline: ComplexitySnapshot,
  target: ComplexitySnapshot,
  changeSet: ChangeSet,
): {
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
} {
  const mappings = new Map<string, ReadonlyMap<string, string>>();
  return {
    baselineObservations: baseline.observations.flatMap((observation) => {
      if (!observation.identity.includes("class-scope=")) return [observation];
      const file = observation.entity?.file;
      if (file === undefined) return [];
      let identities = mappings.get(file);
      if (identities === undefined) {
        const before = baseline.files[file];
        const after = target.files[file];
        identities =
          before === undefined || after === undefined
            ? new Map()
            : reusedFileMembers(file, before, after, changeSet);
        mappings.set(file, identities);
      }
      const identity = identities.get(observation.identity);
      return identity === undefined ? [] : [{ ...observation, identity }];
    }),
    targetObservations: target.observations,
  };
}
