import { displayResultForPolicy } from "../checks/display-policy.js";
import { isConfigurableRuleCheckId } from "../config/settings-registry.js";
import {
  type ResolvedCheckPolicy,
  type ResolvedConfig,
} from "../config/schema.js";
import { type CheckId, isCheckId } from "../core/check-ids.js";
import { summarizeChecks } from "../core/summarize.js";
import type { CheckResult, Finding, RunSummary } from "../core/types.js";
import type { CheckExecutionResult } from "../checks/adapter.js";
import { sanitizeCheckResult } from "../checks/sanitize-result.js";
import type { FilePolicyResolver } from "../config/file-policy.js";

export interface PolicyDecision {
  exitCode: 0 | 1 | 2;
  outcome: "pass" | "blocked" | "incomplete";
  results: readonly CheckResult[];
  summary: RunSummary;
}

export function evaluatePolicy(
  executions: readonly CheckExecutionResult[],
  config: ResolvedConfig,
): PolicyDecision {
  const evaluated = executions.flatMap(
    ({ result, policy, policyForFile }): CheckResult[] => {
      const displayed = displayResultForPolicy(result, policy, policyForFile);
      if (displayed === undefined) return [];
      if (displayed.status !== "incomplete") return [displayed];
      return [
        {
          ...displayed,
          incompleteDisposition:
            displayed.incompleteDisposition ??
            (config.failOnIncomplete ? "block" : "warn"),
        },
      ];
    },
  );
  const summary = summarizeChecks(evaluated);

  const hasBlockingIncomplete = evaluated.some(
    (result) =>
      result.status === "incomplete" &&
      result.incompleteDisposition === "block",
  );

  return {
    ...scanOutcome(summary, hasBlockingIncomplete),
    results: evaluated,
    summary,
  };
}

export function scanOutcome(
  summary: Pick<RunSummary, "failed">,
  blockingIncomplete: boolean,
): Pick<PolicyDecision, "outcome" | "exitCode"> {
  if (blockingIncomplete) return { exitCode: 2, outcome: "incomplete" };
  if (summary.failed > 0) return { exitCode: 1, outcome: "blocked" };
  return { exitCode: 0, outcome: "pass" };
}
