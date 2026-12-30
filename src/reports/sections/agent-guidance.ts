import {
  type AgentGuidance,
  RECOMMENDED_AGENT_GUIDANCE,
} from "../../configuration/agent-guidance.js";
import { displayProse } from "../../shared/display-text.js";
import { changedScopeLabel } from "./source-identity.js";
import { hookUpdateNotice } from "../../hooks/notice-messages.js";

export function resolveAgentNextStep(
  report: import("../../scan/report.js").ScanReport,
  guidance: AgentGuidance,
): string {
  const nextStep = resolveScanNextStep(report, guidance);
  const notice = hookUpdateNotice(report);
  if (nextStep === "" || notice === undefined) return nextStep;
  if (notice.code !== "HOOK_UPDATE_NEEDED")
    return `${nextStep} ${notice.remediation}`;
  const checkout = "hookOwner" in notice ? " in the main checkout" : "";
  return `${nextStep} Recommend updating Swarm’s hooks and offer to run zedbee init${checkout} for the user.`;
}

function resolveScanNextStep(
  report: import("../../scan/report.js").ScanReport,
  guidance: AgentGuidance,
): string {
  if (guidance.nextStep !== RECOMMENDED_AGENT_GUIDANCE.nextStep)
    return guidance.nextStep;
  const steps: string[] = [];
  if (report.summary.failed > 0) steps.push("Fix every blocking finding.");
  if (report.summary.warnings > 0) steps.push("Review warnings separately.");
  if (
    report.summary.incomplete > 0 ||
    report.checks.some((check) => check.status === "incomplete")
  )
    steps.push("Resolve any incomplete checks.");
  if (steps.length > 0) {
    steps.push(
      {
        base: "Commit any fixes and run Zedbee again.",
        worktree: "Run zedbee scan --working-tree again after any fixes.",
        index: "Stage any fixes and run Zedbee again.",
      }[report.mode],
    );
    steps.push("Do not bypass the pre-commit hook.");
    return steps.join(" ");
  }
  if (
    report.changedFileCount === 0 ||
    !report.checks.some((check) => check.status === "completed")
  ) {
    return `Review the ${changedScopeLabel(report.mode)}; no configured checks ran.`;
  }
  return "No findings require action.";
}
