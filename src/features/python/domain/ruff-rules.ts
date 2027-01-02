import { incompletePythonAnalysis } from "../contract/analysis-error.js";
import {
  isSyntaxCheck,
  selectedChecks,
  type PythonSnapshotFile,
} from "./snapshot-contract.js";

export const lintDefaults = ["E4", "E7", "E9", "F"];
export const securityDefaults = ["S102", "S307", "S501", "S506"];

function selectedRules(file: PythonSnapshotFile): string[] {
  const checks = selectedChecks(file);
  return [
    ...(checks.includes("lint")
      ? (file.policy?.lintRules ?? lintDefaults)
      : []),
    ...(checks.includes("security")
      ? (file.policy?.securityRules ?? securityDefaults)
      : []),
    // Also run for readability, since only Ruff can tell if syntax is valid.
    ...(checks.some(isSyntaxCheck) ? ["C901"] : []),
  ];
}

/** Files grouped by rule selection, since one Ruff run has one selection. */
export type RuleGroups = Map<string, PythonSnapshotFile[]>;

export function addToRuleGroup(
  groups: RuleGroups,
  file: PythonSnapshotFile,
): void {
  const rules = selectedRules(file);
  if (rules.some((rule) => !/^[A-Z][A-Z0-9]*$/u.test(rule)))
    throw incompletePythonAnalysis();
  if (!rules.length) return;
  const key = [...new Set(rules)].sort().join(",");
  const group = groups.get(key);
  if (group) group.push(file);
  else groups.set(key, [file]);
}

/** Split a group so each command line stays within the platform's limit. */
export function* ruffBatches(
  executable: string,
  rules: string,
  group: readonly PythonSnapshotFile[],
): Generator<PythonSnapshotFile[]> {
  for (let offset = 0; offset < group.length;) {
    // Windows has a 32,767 UTF-16 code unit command-line limit. Allow
    // ample room for quoting/escaping, the executable and fixed options.
    let budget = 24000 - 2 * (rules.length + executable.length);
    if (budget <= 0) throw incompletePythonAnalysis();
    const files: PythonSnapshotFile[] = [];
    while (offset < group.length && files.length < 100) {
      const file = group[offset]!;
      const cost = 2 * file.path.length + 4;
      if (cost > budget && files.length) break;
      if (cost > budget) throw incompletePythonAnalysis();
      files.push(file);
      budget -= cost;
      offset++;
    }
    yield files;
  }
}
