import {
  CHECK_DEFINITIONS,
  type CheckDefinition,
} from "../../catalog/check-definitions.js";
import type { CheckId } from "../../configuration/schema.js";

export type ObservationInputCoverage = CheckDefinition["observationInputs"];

export interface ManagedCheckMetadata {
  readonly id: CheckId;
  /** Inputs outside this declaration make observation caching ineligible. */
  readonly observationInputs: ObservationInputCoverage;
}

/**
 * Engine-free check metadata. Runner/controller code may import this module
 * without loading analyzer packages.
 */
export const CHECK_METADATA = Object.freeze(
  Object.fromEntries(
    Object.entries(CHECK_DEFINITIONS).map(([id, { observationInputs }]) => [
      id,
      Object.freeze({ id, observationInputs }),
    ]),
  ),
) as {
  readonly [K in CheckId]: Readonly<{
    id: K;
    observationInputs: (typeof CHECK_DEFINITIONS)[K]["observationInputs"];
  }>;
};

export type CacheableObservationCheckId = {
  [
    K in CheckId
  ]: (typeof CHECK_METADATA)[K]["observationInputs"] extends "disabled"
    ? never
    : K;
}[CheckId];

export function managedCheckMetadata(
  checkId: string,
): ManagedCheckMetadata | undefined {
  if (!Object.hasOwn(CHECK_METADATA, checkId)) return undefined;
  return CHECK_METADATA[checkId as CheckId];
}

export function isCacheableObservationCheck(
  checkId: string,
): checkId is CacheableObservationCheckId {
  const inputs = managedCheckMetadata(checkId)?.observationInputs;
  return inputs !== undefined && inputs !== "disabled";
}

/** Dependency manifests follow the same capability as collection/cache eligibility. */
export function requiresDependencyInputs(checkId: string): boolean {
  return (
    managedCheckMetadata(checkId)?.observationInputs ===
    "installed-dependencies"
  );
}
