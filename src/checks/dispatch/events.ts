import type { CheckResult } from "../../findings/types.js";

interface CheckEventBase {
  checkId: string;
  target: string;
  timestamp: number;
}

export interface CheckQueuedEvent extends CheckEventBase {
  type: "check-queued";
}

export interface CheckRunningEvent extends CheckEventBase {
  type: "check-running";
}

export interface CheckCompletedEvent extends CheckEventBase {
  type: "check-completed";
  result: CheckResult;
}

export interface NetworkDisclosureEvent extends CheckEventBase {
  type: "network-disclosure";
  services: readonly string[];
  metadata: readonly string[];
}

export interface GitSoftTimeoutEvent extends CheckEventBase {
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

export interface ScanPhaseEvent extends CheckEventBase {
  type: "scan-phase";
  phase: ScanPhase;
}

export interface ScanColdReferenceEvent extends CheckEventBase {
  type: "scan-cold-reference";
  workload: "simple" | "multi";
}

export interface ScanTimingHistoryEvent extends CheckEventBase {
  type: "scan-timing-history";
  durationMs: number;
}

export interface MergeParentEvent extends CheckEventBase {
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

export interface ParentCheckSettledEvent extends CheckEventBase {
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
