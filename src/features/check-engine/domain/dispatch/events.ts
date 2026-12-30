import type { CheckResult } from "../../../../core/findings/types.js";

interface CheckEventBase {
  checkId: string;
  target: string;
  timestamp: number;
}

interface CheckQueuedEvent extends CheckEventBase {
  type: "check-queued";
}

interface CheckRunningEvent extends CheckEventBase {
  type: "check-running";
}

interface CheckCompletedEvent extends CheckEventBase {
  type: "check-completed";
  result: CheckResult;
}

interface NetworkDisclosureEvent extends CheckEventBase {
  type: "network-disclosure";
  services: readonly string[];
  metadata: readonly string[];
}

interface GitSoftTimeoutEvent extends CheckEventBase {
  type: "git-soft-timeout";
}

/** Scan work outside individual checks; never contributes to check counts. */
export type ScanPhase =
  | "configuration"
  | "baseline-resolution"
  | "change-discovery"
  | "snapshot-construction"
  | "baseline-inspection"
  | "target-inspection"
  | "project-inspection"
  | "source-capture"
  | "dispatch"
  | "policy-evaluation"
  | "cleanup";

interface ScanPhaseEvent extends CheckEventBase {
  type: "scan-phase";
  phase: ScanPhase;
}

interface ScanColdReferenceEvent extends CheckEventBase {
  type: "scan-cold-reference";
  workload: "simple" | "multi";
}

interface ScanTimingHistoryEvent extends CheckEventBase {
  type: "scan-timing-history";
  durationMs: number;
}

interface MergeParentEvent extends CheckEventBase {
  type: "merge-parent";
  parent: number;
  total: number;
}

export function checkProgressStatus(result: CheckResult) {
  if (result.status === "skipped") return "SKIPPED";
  if (result.status === "incomplete") return "INCOMPLETE";
  if (result.findings.some((finding) => finding.severity === "error"))
    return "FAIL";
  return result.findings.length ? "WARN" : "PASS";
}

interface ParentCheckSettledEvent extends CheckEventBase {
  type: "parent-check-settled";
  status: ReturnType<typeof checkProgressStatus>;
}

export type ScanEvent =
  | MergeParentEvent
  | ParentCheckSettledEvent
  | CheckQueuedEvent
  | CheckRunningEvent
  | CheckCompletedEvent
  | NetworkDisclosureEvent
  | GitSoftTimeoutEvent
  | ScanTimingHistoryEvent
  | ScanColdReferenceEvent
  | ScanPhaseEvent;
