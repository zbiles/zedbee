import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { SnapshotSet } from "./observation-set.js";
import { CHECK_IDS } from "../../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type { ResolvedCheckPolicy } from "../../../../core/configuration/resolved-config.js";
import type { ResolvedComplexityPolicy } from "../../../../core/configuration/resolved-config.js";
import type { ResolvedDuplicationPolicy } from "../../../../core/configuration/resolved-config.js";
import { type MetricDeltaPolicy, prepareMetricAttribution } from "./metrics.js";
import type {
  ChangedEntity,
  Finding,
  Observation,
} from "../../../../core/findings/types.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import { fingerprintObservation } from "../../../../core/findings/attribution/fingerprint.js";

export function effectiveMetricPolicy(
  checkId: string,
  policy: Readonly<ResolvedCheckPolicy>,
): MetricDeltaPolicy | undefined {
  // Vulnerability severity is descriptive evidence, not a user-configured
  // threshold. It participates in ordinary baseline identity comparison.
  const metric = checkDefinition(checkId)?.metric;
  if (metric === "severity") return undefined;

  const isComplexity = metric === "complexity";
  const isDuplication = metric === "cloned-share";
  const limit = isComplexity
    ? (policy as ResolvedComplexityPolicy).max
    : isDuplication
      ? (policy as ResolvedDuplicationPolicy).threshold
      : undefined;
  const validLimit = isComplexity
    ? typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
    : isDuplication
      ? typeof limit === "number" &&
        Number.isFinite(limit) &&
        limit >= 0 &&
        limit <= 100
      : false;
  if (!validLimit || limit === undefined) {
    throw new TypeError("Metric check has no supported effective policy limit");
  }
  const blockWorsening = isComplexity
    ? ((policy as ResolvedComplexityPolicy).blockWorsening ?? false)
    : false;
  if (typeof blockWorsening !== "boolean") {
    throw new TypeError("Metric check has an invalid worsening policy");
  }
  return Object.freeze({ limit, blockWorsening });
}

export function metricFindings(
  checkId: string,
  { baseline, target }: SnapshotSet,
  entities: readonly ChangedEntity[],
  context: CheckRunContext,
): Finding[] {
  if (!target.some((observation) => observation.metric !== undefined))
    return [];
  if (checkDefinition(checkId)?.metric === "severity") return [];
  if (!CHECK_IDS.includes(checkId as CheckId)) {
    throw new TypeError("Metric check has no supported effective policy limit");
  }
  const baselineByFingerprint = new Map<string, Observation>();
  for (const observation of baseline.filter(
    (candidate) => candidate.metric !== undefined,
  )) {
    const fingerprint = fingerprintObservation(observation);
    baselineByFingerprint.set(fingerprint, observation);
  }

  const attributeMetric = prepareMetricAttribution(entities);
  return target
    .filter((observation) => observation.metric !== undefined)
    .map((observation) => {
      const fingerprint = fingerprintObservation(observation);
      const baselineObservation = baselineByFingerprint.get(fingerprint);
      const file = observation.entity?.file ?? observation.location?.file;
      const resolvedPolicy =
        file === undefined
          ? context.policy
          : context.policyForFile(checkId as CheckId, file, "target");
      const policy = effectiveMetricPolicy(checkId, resolvedPolicy);
      if (policy === undefined) {
        throw new TypeError(
          "Metric check has no supported effective policy limit",
        );
      }
      return attributeMetric(baselineObservation, observation, policy);
    });
}
