import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { Finding, Observation } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  engineCheck,
  isEnabled,
  type PythonSide,
  type PythonSides,
} from "./analysis-side.js";
import { comparePythonDiagnostics } from "./attribution.js";

type RuleCheckId = "lint" | "structuralSecurity";

function observations(
  id: RuleCheckId,
  context: CheckRunContext,
  snapshot: PythonSide,
  side: SnapshotSide,
): Observation[] {
  const check = engineCheck[id];
  return snapshot.result.files.flatMap((file) =>
    !isEnabled(context, id, file.path, side)
      ? []
      : file.diagnostics
          .filter((d) => d.check === check)
          .map((d) => ({
            check: id,
            rule: d.ruleId,
            identity: d.ruleId,
            severity: "error" as const,
            message: d.message,
            location: {
              file: file.path,
              startLine: d.line,
              endLine: d.endLine,
              startColumn: d.column,
              endColumn: d.endColumn,
            },
          })),
  );
}

/** Target paths whose earlier version this check read and Ruff could parse. */
function analyzedBefore(
  id: RuleCheckId,
  context: CheckRunContext,
  baseline: PythonSide,
): ReadonlySet<string> {
  const parsed = new Set(
    baseline.result.files
      .filter(
        ({ path, invalidSyntaxLine }) =>
          invalidSyntaxLine === undefined &&
          isEnabled(context, id, path, "baseline"),
      )
      .map(({ path }) => path),
  );
  return new Set(
    [...context.changeSet.files.values()]
      .filter(({ path, previousPath }) => parsed.has(previousPath ?? path))
      .map(({ path }) => path),
  );
}

/** Attribute lint and security diagnostics by comparing both snapshots. */
export function pythonRuleFindings(
  id: RuleCheckId,
  context: CheckRunContext,
  { baseline, target }: PythonSides,
): Finding[] {
  return comparePythonDiagnostics({
    baseline: observations(id, context, baseline, "baseline"),
    target: observations(id, context, target, "target"),
    baselineFiles: baseline.files,
    targetFiles: target.files,
    analyzedBefore: analyzedBefore(id, context, baseline),
    changes: context.changeSet,
  });
}
