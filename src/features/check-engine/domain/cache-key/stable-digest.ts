import { sha256Hex } from "../../../../shared/sha256.js";
import { compareCodeUnits } from "../../../../shared/compare.js";

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, nested]) => [key, stable(nested)]),
  );
}

export function stableDigest(value: unknown): string {
  return sha256Hex(JSON.stringify(stable(value)));
}
