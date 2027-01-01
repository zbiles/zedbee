import { sha256Hex } from "../../../shared/sha256.js";
import { checkLabel } from "../../../core/catalog/check-label.js";
import type { Finding } from "../../../core/findings/types.js";
import type { ChangedFile } from "../../../core/git/change-set.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  engineCheck,
  type PythonSide,
  type PythonSides,
} from "./analysis-side.js";
import type { PythonCheck, PythonDiagnostic } from "./snapshot-contract.js";

type ComplexityCheckId = "cyclomaticComplexity" | "readabilityComplexity";

type MetricDiagnostic = PythonDiagnostic &
  Required<Pick<PythonDiagnostic, "metric" | "entity">>;

interface MeasuredFunction {
  readonly path: string;
  readonly diagnostic: MetricDiagnostic;
  readonly previous: PythonDiagnostic | undefined;
  readonly changed: ChangedFile | undefined;
}

function indexFunctions(
  side: PythonSide,
  check: PythonCheck,
): Map<string, PythonDiagnostic> {
  const index = new Map<string, PythonDiagnostic>();
  for (const file of side.result.files)
    for (const d of file.diagnostics)
      if (d.check === check && d.entity)
        index.set(`${file.path}\0${d.entity.identity}`, d);
  return index;
}

/** Whether the staged change pushed this function over, or further over. */
function isStagedRegression(
  { diagnostic, previous, changed }: MeasuredFunction,
  policy: { readonly max: number; readonly blockWorsening: boolean },
): boolean {
  const { entity, metric } = diagnostic;
  const overlaps =
    changed?.addedRanges.some(
      (range) => range.start <= entity.endLine && range.end >= entity.startLine,
    ) ?? false;
  return (
    overlaps &&
    (previous?.metric === undefined ||
      previous.metric <= policy.max ||
      (policy.blockWorsening && metric > previous.metric))
  );
}

function complexityFinding(
  id: ComplexityCheckId,
  { path, diagnostic }: MeasuredFunction,
  max: number,
  staged: boolean,
): Finding {
  return {
    id: sha256Hex(`${id}\0${path}\0${diagnostic.entity.identity}`),
    check: id,
    rule: diagnostic.ruleId,
    severity: "error",
    message: `${checkLabel(id)} of '${diagnostic.entity.name}' is ${diagnostic.metric}; the configured limit is ${max}.`,
    location: {
      file: path,
      startLine: diagnostic.line,
      endLine: diagnostic.endLine,
    },
    attribution: {
      kind: staged ? "metric-delta" : "none",
      staged,
      evidence: staged
        ? [
            "The changed Python function exceeds its configured complexity limit",
          ]
        : [],
    },
  };
}

/** Report functions over the limit, comparing each with its earlier self. */
export function pythonComplexityFindings(
  id: ComplexityCheckId,
  context: CheckRunContext,
  { baseline, target }: PythonSides,
): Finding[] {
  const check = engineCheck[id];
  const old = indexFunctions(baseline, check);
  const findings: Finding[] = [];
  for (const { path, diagnostics } of target.result.files)
    for (const d of diagnostics) {
      if (d.check !== check || d.metric === undefined || !d.entity) continue;
      const policy = context.policyForFile(id, path, "target");
      if (policy.severity === "off" || d.metric <= policy.max) continue;
      const changed = context.changeSet.files.get(path);
      const measured: MeasuredFunction = {
        path,
        diagnostic: d as MetricDiagnostic,
        previous: old.get(
          `${changed?.previousPath ?? path}\0${d.entity.identity}`,
        ),
        changed,
      };
      const staged = isStagedRegression(measured, policy);
      findings.push(complexityFinding(id, measured, policy.max, staged));
    }
  return findings;
}
