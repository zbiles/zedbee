import { defined } from "#src/shared/defined.js";
import type { CheckTarget } from "#src/core/catalog/check-target.js";
import type { FilePolicyResolver } from "#src/core/configuration/file-policy.js";
import type { ResolvedCheckPolicy } from "#src/core/configuration/resolved-config.js";
import type { CheckResult } from "#src/core/findings/types.js";
import type { CheckExecutionResult } from "#src/core/checks/contract/adapter.js";
import type { CheckFixCandidate } from "#src/core/checks/contract/fix-candidate.js";
import { sanitizeCheckResult } from "#src/core/checks/results/sanitize-result.js";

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
    ...defined({ target }),
    policy,
    ...defined({ policyForFile, fixCandidates }),
  };
}
