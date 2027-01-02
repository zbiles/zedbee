import { defined } from "../../../../shared/defined.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import type {
  Attribution,
  Finding,
  Observation,
} from "../../../../core/findings/types.js";
import { fingerprintSnapshot } from "../../../../core/findings/attribution/fingerprint.js";
import { NO_ATTRIBUTION } from "../../../../core/findings/attribution/no-attribution.js";

export interface MetricDeltaPolicy {
  readonly limit: number;
  readonly blockWorsening: boolean;
}

const COMPLEXITY_LABELS: ReadonlyMap<string, string> = new Map([
  ["cyclomatic-complexity", "Cyclomatic"],
  ["readability-complexity", "Readability"],
]);

const LARGEST_PART = / Largest (?:branch|decision) at line \d+ \(\+\d+\)\.$/u;

/** States a complexity score next to the limit and the score it had before. */
function metricMessage(
  { message, metric }: Observation,
  { limit }: MetricDeltaPolicy,
  before: number | undefined,
): string {
  const label = COMPLEXITY_LABELS.get(metric?.name ?? "");
  if (label === undefined || metric === undefined) return message;
  const worsened =
    before !== undefined && metric.value > before ? `; baseline ${before}` : "";
  const largest = LARGEST_PART.exec(message)?.[0] ?? "";
  return `${label} complexity ${metric.value} (limit ${limit}${worsened}).${largest}`;
}

/** Why this score counts against the change, or undefined if it does not. */
function blockingReason(
  value: number,
  before: number | undefined,
  { limit, blockWorsening }: MetricDeltaPolicy,
): string | undefined {
  if (value <= limit) return undefined;
  if (before === undefined) return "target-only-above-limit";
  if (before <= limit) return "limit-crossing";
  return blockWorsening && value > before ? "worsening-above-limit" : undefined;
}

function metricAttribution(
  identity: string,
  value: number,
  before: number | undefined,
  policy: MetricDeltaPolicy,
): Attribution {
  const reason = blockingReason(value, before, policy);
  if (reason === undefined) return NO_ATTRIBUTION;
  return Object.freeze({
    kind: "metric-delta",
    staged: true,
    evidence: Object.freeze(
      [
        ...(before === undefined ? [] : [`baseline-value:${before}`]),
        `entity:${identity}`,
        `limit:${policy.limit}`,
        `reason:${reason}`,
        `target-value:${value}`,
      ].sort(compareCodeUnits),
    ),
  });
}

/**
 * Compares one function's or file's score with the score it had before. Only
 * scores of changed code can count against the change.
 */
export function attributeMetricDelta(
  baseline: Observation | undefined,
  target: Observation,
  changedIdentities: ReadonlySet<string>,
  policy: MetricDeltaPolicy,
): Finding {
  const { entity, identity, location, metric } = target;
  if (entity === undefined || metric === undefined)
    throw new TypeError("Expected a metric observation to name its entity");
  const before = baseline?.metric?.value;
  return Object.freeze({
    id: fingerprintSnapshot(target),
    check: target.check,
    rule: target.rule,
    severity: target.severity,
    message: metricMessage(target, policy, before),
    location: location ?? Object.freeze({ file: entity.file }),
    ...defined({ remediation: target.remediation }),
    attribution: changedIdentities.has(identity)
      ? metricAttribution(identity, metric.value, before, policy)
      : NO_ATTRIBUTION,
  });
}
