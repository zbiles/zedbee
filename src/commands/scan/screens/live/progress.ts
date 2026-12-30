import {
  checkProgressStatus,
  type ScanEvent,
  type ScanPhase,
} from "../../../../checks/dispatch/events.js";
import { recordActivity, type ActivityEntry } from "./activity.js";
import { stateLabel, type CheckState } from "./check-status.js";

export interface ScanProgress {
  readonly states: Map<string, CheckState>;
  readonly activity: ActivityEntry[];
  parent?: { number: number; total: number };
  phase?: { name: ScanPhase; startedAt: number };
}

export function createScanProgress(
  events: readonly ScanEvent[] = [],
): ScanProgress {
  const progress: ScanProgress = { states: new Map(), activity: [] };
  for (const event of events) updateScanProgress(progress, event);
  return progress;
}

function setCheckState(
  { states }: ScanProgress,
  event: ScanEvent,
  state: Omit<CheckState, "id">,
): void {
  const key = `${event.checkId}\u0000${event.target}`;
  states.set(key, {
    id: states.get(key)?.id ?? stateLabel(event),
    ...state,
  });
}

function endParentComparison(progress: ScanProgress): void {
  progress.states.clear();
  delete progress.parent;
  delete progress.phase;
}

export function updateScanProgress(
  progress: ScanProgress,
  event: ScanEvent,
): void {
  recordActivity(progress.activity, event);
  switch (event.type) {
    case "scan-phase":
      progress.phase = { name: event.phase, startedAt: event.timestamp };
      return;
    case "merge-parent":
      endParentComparison(progress);
      progress.parent = { number: event.parent, total: event.total };
      return;
    case "parent-check-settled":
      setCheckState(progress, event, { status: event.status });
      return;
    case "check-queued":
      setCheckState(progress, event, { status: "QUEUED" });
      return;
    case "check-running":
      setCheckState(progress, event, {
        status: "RUNNING",
        startedAt: event.timestamp,
      });
      return;
    case "check-completed":
      // The aggregate stream starts after all parent comparisons settle.
      if (progress.parent !== undefined) endParentComparison(progress);
      setCheckState(progress, event, {
        status: checkProgressStatus(event.result),
      });
  }
}
