import type {
  CheckResult,
  StructuralParseFailures,
} from "../../../../../core/findings/types.js";
import type { ScanReport } from "../../../../reports/index.js";
import { countNoun } from "../../../../../shared/count-label.js";
import { checkName, findingCheckLabel } from "./check-label.js";
import { checkDefinition } from "../../../../../core/catalog/check-definitions.js";

interface DiagnosticField {
  readonly label: string;
  readonly value: string;
}

export interface IncompleteCheckPresentation {
  readonly title: string;
  readonly fields: readonly DiagnosticField[];
}

type Comparison = Pick<ScanReport, "mode" | "mergeParents">;

function comparisonLabel(
  error: NonNullable<CheckResult["error"]>,
  comparison: Comparison,
): string | undefined {
  if (error.snapshot === undefined) return undefined;
  if (comparison.mergeParents !== undefined) {
    if (error.snapshot === "staged")
      return comparison.mode === "worktree"
        ? "Working-tree merge"
        : "Staged merge";
    return error.comparisonParent === undefined
      ? "Merge parent"
      : `Merge parent ${error.comparisonParent.slice(0, 12)}`;
  }
  if (comparison.mode === "base")
    return error.snapshot === "last-commit" ? "Merge base" : "Selected commit";
  if (error.snapshot === "last-commit") return "Previous commit";
  return comparison.mode === "worktree" ? "Working files" : "Staged files";
}

function parseFailureFields(
  failures: StructuralParseFailures,
  mode: ScanReport["mode"],
): DiagnosticField[] {
  const fields = failures.files.slice(0, 10).map((file) => ({
    label:
      file.snapshot === "staged"
        ? mode === "worktree"
          ? "Working tree"
          : "Staged"
        : file.snapshot === "baseline"
          ? "Baseline"
          : "Target",
    value: `${file.path}:${file.line}:${file.column} · ${file.reason}`,
  }));
  if (failures.files.length > 10) {
    fields.push({
      label: "More",
      value: `${failures.files.length - 10} more. Use --format json for all recorded failures.`,
    });
  }
  if (failures.omitted > 0) {
    fields.push({
      label: "Limit",
      value: `${failures.omitted} additional parse failures exceeded the report limit.`,
    });
  }
  return fields;
}

function problemFields(
  check: CheckResult,
  comparison: Comparison,
): DiagnosticField[] {
  const fields: DiagnosticField[] = [];
  const add = (label: string, value: string | undefined): void => {
    if (value !== undefined) fields.push({ label, value });
  };
  const error = check.error;
  if (error === undefined) return fields;
  add("Issue", error.message);
  if (error.parseFailures === undefined) add("Path", error.path);
  add("Checked version", comparisonLabel(error, comparison));
  if (error.projectPaths !== undefined) {
    add(
      countNoun(error.projectPaths.length, "Loaded project"),
      error.projectPaths.join(", "),
    );
  }
  if (error.parseFailures !== undefined) {
    fields.push(...parseFailureFields(error.parseFailures, comparison.mode));
  } else if (error.paths !== undefined) {
    add("Affected files", String(error.paths.length));
    for (const path of error.paths.slice(0, 10)) add("File", path);
    if (error.paths.length > 10)
      add("More files", String(error.paths.length - 10));
  }
  add("Cleanup", error.temporaryPath);
  add("Fix", error.remediation);
  if (check.incompleteDisposition !== undefined) {
    add(
      "Availability",
      check.incompleteDisposition === "block"
        ? "blocks the commit until this check can finish"
        : "does not block the commit by itself",
    );
  }
  return fields;
}

/** Problems of the scan itself belong to no check. */
function isNamedCheck({ checkId, error }: CheckResult): boolean {
  return error !== undefined && checkDefinition(checkId) !== undefined;
}

/** Describes each problem once, with every check that it stopped. */
export function presentIncompleteChecks(
  checks: readonly CheckResult[],
  comparison: Comparison = { mode: "index" },
): IncompleteCheckPresentation[] {
  const problems = new Map<
    string,
    IncompleteCheckPresentation & { readonly names: Set<string> }
  >();
  for (const check of checks) {
    if (check.status !== "incomplete") continue;
    const title =
      check.error?.code.replaceAll("_", " ") ??
      `${findingCheckLabel(check.checkId).toUpperCase()} INCOMPLETE`;
    const fields = problemFields(check, comparison);
    const key = JSON.stringify([title, fields]);
    const problem = problems.get(key) ?? { title, fields, names: new Set() };
    if (isNamedCheck(check)) problem.names.add(checkName(check));
    problems.set(key, problem);
  }
  return [...problems.values()].map(({ title, fields, names }) => ({
    title,
    fields:
      names.size === 0
        ? fields
        : [
            {
              label: countNoun(names.size, "Check"),
              value: [...names].join(", "),
            },
            ...fields,
          ],
  }));
}
