import { compareCodeUnits } from "../../../../../shared/compare.js";
import type { NetworkDisclosure } from "../../../../reports/index.js";

interface SerializedDisclosure {
  readonly checkId: string;
  readonly target: string;
  readonly services: readonly string[];
  readonly metadata: readonly string[];
}

/**
 * Serialize network disclosures into the shared machine-readable shape used
 * by the JSON and SARIF reports. Both renderers must emit disclosures — and
 * the metadata and services within them — in the same order every run, so
 * that identical reports produce byte-identical output.
 */
export function serializeNetworkDisclosures(
  disclosures: readonly NetworkDisclosure[],
): SerializedDisclosure[] {
  return [...disclosures]
    .sort(
      (left, right) =>
        compareCodeUnits(left.checkId, right.checkId) ||
        compareCodeUnits(left.target, right.target),
    )
    .map((disclosure) => ({
      checkId: disclosure.checkId,
      target: disclosure.target,
      services: [...disclosure.services].sort(compareCodeUnits),
      metadata: [...disclosure.metadata].sort(compareCodeUnits),
    }));
}
