import {
  checkProgressStatus,
  type ScanEvent,
} from "../../../../checks/dispatch/events.js";
import { coldScanReference } from "../../../../reports/sections/cold-scan-reference.js";
import { SCAN_PHASE_LABELS } from "../../../../reports/sections/scan-phase-labels.js";
import { countLabel, countNoun } from "../../../../shared/count-label.js";
import type { ThemeTone } from "../../../../terminal/theme.js";
import { stateLabel, statusTone } from "./check-status.js";

const VISIBLE_ENTRIES = 6;

export interface ActivityEntry {
  key: string;
  text: string;
  tone: ThemeTone;
  kind?: "cold-reference";
}

type CompletedEvent = Extract<ScanEvent, { type: "check-completed" }>;

function findingCountText({ result }: CompletedEvent): string {
  const blocking = result.findings.filter(
    ({ severity }) => severity === "error",
  ).length;
  const warnings = result.findings.length - blocking;
  if (blocking > 0 && warnings > 0) {
    return `${blocking} blocking · ${countLabel(warnings, "warning")}`;
  }
  const count = blocking || warnings;
  const noun = countNoun(count, "finding");
  return `${count} ${blocking > 0 ? "blocking " : ""}${noun}`;
}

function completedText(event: CompletedEvent): string {
  const status = checkProgressStatus(event.result);
  if (status === "PASS") return "passed";
  if (status === "SKIPPED") return "skipped";
  if (status === "INCOMPLETE") return "incomplete";
  return findingCountText(event);
}

function activityText(event: ScanEvent): string | undefined {
  switch (event.type) {
    case "scan-cold-reference":
      return coldScanReference(event.workload);
    case "scan-timing-history":
      return `A similar previous scan took about ${Math.round(event.durationMs / 1000)}s; this scan may differ.`;
    case "scan-phase":
      return SCAN_PHASE_LABELS[event.phase];
    case "merge-parent":
      return `Comparing merge parent ${event.parent} of ${event.total}`;
    case "parent-check-settled":
    case "check-queued":
      return undefined;
    case "network-disclosure":
      return `${stateLabel(event)}: online metadata → ${event.services.join(", ")}`;
    case "git-soft-timeout":
      return "Zedbee: Git command is still running after the configured soft timeout";
    case "check-running":
      return `${stateLabel(event)}: checking…`;
    case "check-completed":
      return `${stateLabel(event)}: ${completedText(event)}`;
  }
}

function activityTone(event: ScanEvent): ThemeTone {
  switch (event.type) {
    case "network-disclosure":
    case "git-soft-timeout":
      return "warning";
    case "check-running":
      return "pass";
    case "check-completed":
      return statusTone(checkProgressStatus(event.result));
    default:
      return "muted";
  }
}

/** Adds the event's line, keeping only the most recent ones. */
export function recordActivity(
  activity: ActivityEntry[],
  event: ScanEvent,
): void {
  if (event.type === "scan-timing-history") {
    const reference = activity.findIndex(
      (item) => item.kind === "cold-reference",
    );
    if (reference >= 0) activity.splice(reference, 1);
  }
  const text = activityText(event);
  if (text === undefined) return;
  activity.push({
    key: `${event.checkId}-${event.target}-${event.type}-${event.timestamp}`,
    text,
    ...(event.type === "scan-cold-reference"
      ? { kind: "cold-reference" as const }
      : {}),
    tone: activityTone(event),
  });
  if (activity.length > VISIBLE_ENTRIES) activity.shift();
}
