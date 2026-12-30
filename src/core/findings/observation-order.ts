import { compareCodeUnits } from "../../shared/compare.js";
import type { Observation } from "./types.js";

/** Stable report order: by identity, then by message for equal identities. */
export function compareObservations(
  left: Observation,
  right: Observation,
): number {
  return (
    compareCodeUnits(left.identity, right.identity) ||
    compareCodeUnits(left.message, right.message)
  );
}
