import { sha256Hex } from "../../../shared/sha256.js";
import { checkLabel } from "../../../core/catalog/check-label.js";
import type { Finding } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import type { LineRange } from "../../../core/git/change-set.js";
import { engineCheck, type PythonSides } from "./analysis-side.js";
import {
  measuredFunctions,
  pairWithEarlier,
  type MeasuredFunction,
} from "./pair-functions.js";

type ComplexityCheckId = "cyclomaticComplexity" | "readabilityComplexity";

/** Whether the staged change pushed this function over, or further over. */
function isStagedRegression(
  { diagnostic }: MeasuredFunction,
  previous: MeasuredFunction | undefined,
  addedRanges: readonly LineRange[],
  policy: { readonly max: number; readonly blockWorsening: boolean },
): boolean {
  const { entity, metric } = diagnostic;
  const earlier = previous?.diagnostic.metric;
  const overlaps = addedRanges.some(
    (range) => range.start <= entity.endLine && range.end >= entity.startLine,
  );
  return (
    overlaps &&
    (earlier === undefined ||
      earlier <= policy.max ||
      (policy.blockWorsening && metric > earlier))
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
  const { changeSet } = context;
  const policyFor = ({ path }: MeasuredFunction) =>
    context.policyForFile(id, path, "target");
  const isOverLimit = (measured: MeasuredFunction) => {
    const { severity, max } = policyFor(measured);
    return severity !== "off" && measured.diagnostic.metric > max;
  };
  const current = measuredFunctions(target, check, changeSet);
  const previous = pairWithEarlier(
    measuredFunctions(baseline, check),
    current,
    isOverLimit,
  );
  return current.filter(isOverLimit).map((measured) => {
    const policy = policyFor(measured);
    const staged = isStagedRegression(
      measured,
      previous.get(measured),
      changeSet.files.get(measured.path)?.addedRanges ?? [],
      policy,
    );
    return complexityFinding(id, measured, policy.max, staged);
  });
}
