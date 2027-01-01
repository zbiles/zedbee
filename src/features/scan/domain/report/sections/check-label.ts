import { checkLabel } from "../../../../../core/catalog/check-label.js";
import type {
  CheckResult,
  Finding,
} from "../../../../../core/findings/types.js";
import { CHECK_IDS } from "../../../../../core/catalog/check-ids.js";
import { checkDefinition } from "../../../../../core/catalog/check-definitions.js";

/** Checks whose Python files go to another tool than their other files. */
const PYTHON_TOOLS: Readonly<Record<string, string>> = {
  lint: "Ruff",
  structuralSecurity: "Ruff",
  cyclomaticComplexity: "Ruff",
  readabilityComplexity: "Zedbee",
};

/** The tool that a check normally uses. */
export function checkTool(checkId: string): string {
  if (checkId === "zedbee") return "Zedbee";
  return checkDefinition(checkId)?.tool ?? checkId;
}

/** The tool that reported this finding. */
export function findingTool({ check, rule, location }: Finding): string {
  // A project's own Prettier can also format Python, so go by the rule.
  if (rule === "ruff-format") return "Ruff";
  const python = /\.pyi?$/u.test(location?.file ?? "");
  return (python ? PYTHON_TOOLS[check] : undefined) ?? checkTool(check);
}

/** Every name that can start a finding. */
export const FINDING_TOOLS: readonly string[] = [
  ...new Set([
    ...[...CHECK_IDS, "zedbee"].map(checkTool),
    ...Object.values(PYTHON_TOOLS),
  ]),
];

/** The check, and the workspace it ran in unless that is the root. */
export function checkName({ checkId, target }: CheckResult): string {
  const label = checkLabel(checkId);
  return target === undefined || target === "."
    ? label
    : `${label} (${target})`;
}
