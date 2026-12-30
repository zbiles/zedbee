import type { CheckTarget } from "../../catalog/check-target.js";
import type { FilePolicyResolver } from "../../configuration/file-policy.js";
import type { ResolvedCheckPolicy } from "../../configuration/resolved-config.js";
import type { CheckResult } from "../../findings/types.js";
import type { CheckExecutionResult } from "../contract/adapter.js";
import type { CheckFixCandidate } from "../results/fix-candidate.js";
import { sanitizeCheckResult } from "../results/sanitize-result.js";

/** Wraps a result with the policy that later decides whether it blocks. */
export function executionResult(
  result: CheckResult,
  policy: Readonly<ResolvedCheckPolicy> | null,
  scope: {
    readonly target?: CheckTarget;
    readonly policyForFile?: FilePolicyResolver;
    readonly fixCandidates?: readonly CheckFixCandidate[] | undefined;
  } = {},
): CheckExecutionResult {
  const { target, policyForFile, fixCandidates } = scope;
  return {
    result: sanitizeCheckResult(result),
    ...(target === undefined ? {} : { target }),
    policy,
    ...(policyForFile === undefined ? {} : { policyForFile }),
    ...(fixCandidates === undefined ? {} : { fixCandidates }),
  };
}
