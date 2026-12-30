import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import type { PythonCheckId } from "./adapters.js";
import type { PythonCheck, PythonSnapshotResult } from "./snapshot-contract.js";

/** The engine's name for each public check. */
export const engineCheck: Record<PythonCheckId, PythonCheck> = {
  lint: "lint",
  structuralSecurity: "security",
  cyclomaticComplexity: "complexity",
  readabilityComplexity: "readability",
  formatting: "formatting",
};

/** One analyzed snapshot with the source text its results refer to. */
export interface PythonSide {
  readonly result: PythonSnapshotResult;
  readonly files: Readonly<Record<string, string>>;
}

export interface PythonSides {
  readonly baseline: PythonSide;
  readonly target: PythonSide;
}

export function isEnabled(
  context: CheckRunContext,
  id: PythonCheckId,
  path: string,
  side: SnapshotSide,
): boolean {
  return context.policyForFile(id, path, side).severity !== "off";
}
