import { PARSING_ERROR_RULE } from "../../../../../core/findings/rule-names.js";
import { checkDefinition } from "../../../../../core/catalog/check-definitions.js";
import type { Finding } from "../../../../../core/findings/types.js";
import { compareCodeUnits } from "../../../../../shared/compare.js";
import { compareFindings } from "../../../../../core/findings/summarize.js";
import { countNoun } from "../../../../../shared/count-label.js";

// Deliberate code allowlists: arbitrary analyzer prose never establishes causality.
const ACTIONABLE_COMPILER_CODES = new Set([
  "TS1002",
  "TS1003",
  "TS1005",
  "TS1109",
  "TS1128",
  "TS1160", // syntax
  "TS2307",
  "TS2688",
  "TS2792",
  "TS6053",
  "TS6231", // unresolved inputs
  "TS5023",
  "TS5024",
  "TS5070",
  "TS5083",
  "TS5109",
  "TS5110", // configuration
]);

const UNRESOLVED_MODULE_RULES = new Set([
  "typescript/TS2307",
  "typescript/TS2792",
]);

const IMPLICIT_ANY_RULES = new Set([
  "typescript/TS7005",
  "typescript/TS7006",
  "typescript/TS7019",
  "typescript/TS7031",
]);

function isCompilerFinding({ check }: Finding): boolean {
  return checkDefinition(check)?.compiler === "program";
}

export function isUnresolvedModule(finding: Finding): boolean {
  return (
    isCompilerFinding(finding) && UNRESOLVED_MODULE_RULES.has(finding.rule)
  );
}

function priority(finding: Finding): number {
  if (finding.severity !== "error") return 4;
  if (
    finding.rule === PARSING_ERROR_RULE ||
    (isCompilerFinding(finding) &&
      ACTIONABLE_COMPILER_CODES.has(finding.rule.replace("typescript/", "")))
  )
    return 0;
  if (checkDefinition(finding.check)?.urgent) return 1;
  if (
    finding.rule.startsWith("@typescript-eslint/no-unsafe-") ||
    IMPLICIT_ANY_RULES.has(finding.rule)
  )
    return 3;
  return 2;
}

/** Human presentation only; never use this order for canonical JSON or SARIF. */
export function comparePreviewFindings(left: Finding, right: Finding): number {
  return priority(left) - priority(right) || compareFindings(left, right);
}

export function omittedFindingLines(
  all: readonly Finding[],
  shown: readonly Finding[],
): readonly string[] {
  const selected = new Set(shown.map((finding) => finding.id));
  const groups = new Map<string, { finding: Finding; count: number }>();
  for (const finding of all) {
    if (selected.has(finding.id)) continue;
    const key = `${finding.severity}\0${finding.check}\0${finding.rule}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { finding, count: 1 });
  }
  return Object.freeze(
    [...groups.values()]
      .sort(
        (a, b) =>
          comparePreviewFindings(a.finding, b.finding) ||
          compareCodeUnits(a.finding.rule, b.finding.rule),
      )
      .map(
        ({ finding, count }) =>
          `${count} more ${finding.severity === "error" ? "blocking" : "warning"} ${countNoun(count, "finding")}: ${finding.check} / ${finding.rule}.`,
      )
      .concat(
        groups.size === 0 ? [] : ["Complete details are in the full report."],
      ),
  );
}
