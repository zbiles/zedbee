import type { Observation } from "../../../../core/findings/types.js";
import {
  fingerprintObservation,
  normalizeObservation,
} from "../../../../core/findings/attribution/fingerprint.js";
import type { CheckObservationSet } from "../../../../core/checks/contract/adapter.js";
import {
  type CheckTarget,
  sameCheckTarget,
  sanitizeCheckTarget,
} from "../../../../core/catalog/check-target.js";
import { requireObject } from "../../../../shared/is-record.js";

/** Both sides of a collected observation set, normalized and checked. */
export interface SnapshotSet {
  readonly baseline: readonly Observation[];
  readonly target: readonly Observation[];
  readonly projectDelta: boolean;
}

function observations(value: unknown, checkId: string): readonly Observation[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected analyzer observations to be an array");
  }
  return Object.freeze(
    value.map((candidate) => {
      const observation = normalizeObservation(candidate as Observation);
      if (observation.check !== checkId) {
        throw new TypeError("Observation check does not match its adapter");
      }
      return observation;
    }),
  );
}

export function snapshotSet(
  value: CheckObservationSet,
  checkId: string,
  target: CheckTarget,
  requiresBaseline: boolean,
): SnapshotSet {
  const input = requireObject(value, "observation set");
  const returnedCheckId = input.checkId;
  const returnedTarget = sanitizeCheckTarget(input.target as CheckTarget);
  const baseline = observations(input.baselineObservations, checkId);
  const targetObservations = observations(input.targetObservations, checkId);
  const projectDeltaValue = input.projectDelta;
  if (
    projectDeltaValue !== undefined &&
    typeof projectDeltaValue !== "boolean"
  ) {
    throw new TypeError("Expected projectDelta to be a boolean");
  }
  if (returnedCheckId !== checkId || !sameCheckTarget(returnedTarget, target)) {
    throw new TypeError("Observation set does not match its check target");
  }
  if (!requiresBaseline && baseline.length > 0) {
    throw new TypeError("Adapter returned undeclared baseline observations");
  }
  return {
    baseline,
    target: targetObservations,
    projectDelta: projectDeltaValue === true,
  };
}

export function assertUniqueMetricFingerprints(
  side: string,
  input: readonly Observation[],
): void {
  const fingerprints = new Set<string>();
  for (const observation of input) {
    if (observation.metric === undefined) continue;
    const fingerprint = fingerprintObservation(observation);
    if (fingerprints.has(fingerprint)) {
      throw new TypeError(`Duplicate ${side} metric observation fingerprint`);
    }
    fingerprints.add(fingerprint);
  }
}
