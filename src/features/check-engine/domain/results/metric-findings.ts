import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { SnapshotSet } from "./observation-set.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type {
  ResolvedCheckPolicy,
  ResolvedComplexityPolicy,
  ResolvedDuplicationPolicy,
} from "../../../../core/configuration/resolved-config.js";
import { attributeMetricDelta, type MetricDeltaPolicy } from "./metrics.js";
import type {
  ChangedEntity,
  Finding,
  Observation,
} from "../../../../core/findings/types.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import { fingerprintSnapshot } from "../../../../core/findings/attribution/fingerprint.js";

function metricPolicy(
  checkId: string,
  policy: Readonly<ResolvedCheckPolicy>,
): MetricDeltaPolicy {
  switch (checkDefinition(checkId)?.metric) {
    case "complexity": {
      const { max, blockWorsening } = policy as ResolvedComplexityPolicy;
      return { limit: max, blockWorsening };
    }
    case "cloned-share": {
      const { threshold } = policy as ResolvedDuplicationPolicy;
      return { limit: threshold, blockWorsening: false };
    }
    default:
      throw new TypeError("Metric check has no supported policy limit");
  }
}

function hasMetric({ metric }: Observation): boolean {
  return metric !== undefined;
}

/** Findings for scores that have a limit, such as complexity. */
export function metricFindings(
  checkId: string,
  { baseline, target }: SnapshotSet,
  entities: readonly ChangedEntity[],
  context: CheckRunContext,
): Finding[] {
  // A vulnerability's score describes it. No setting limits it.
  if (checkDefinition(checkId)?.metric === "severity") return [];
  const before = new Map(
    baseline
      .filter(hasMetric)
      .map((observation) => [fingerprintSnapshot(observation), observation]),
  );
  const changed = new Set(entities.map(({ identity }) => identity));
  return target.filter(hasMetric).map((observation) => {
    const file = observation.entity?.file ?? observation.location?.file;
    const policy =
      file === undefined
        ? context.policy
        : context.policyForFile(checkId as CheckId, file, "target");
    return attributeMetricDelta(
      before.get(fingerprintSnapshot(observation)),
      observation,
      changed,
      metricPolicy(checkId, policy),
    );
  });
}
