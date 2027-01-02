import { SCAN_PHASE_LABELS } from "#src/features/scan/domain/report/sections/scan-phase-labels.js";
import type { LiveClock } from "./check-status.js";
import type { ScanProgress } from "./progress.js";

/** The phase to show: always, except while dispatched checks are listed. */
export function visiblePhase(
  { phase, states }: ScanProgress,
  { now, elapsedMs }: LiveClock,
): LivePhase | undefined {
  if (states.size > 0 && (phase === undefined || phase.name === "dispatch")) {
    return undefined;
  }
  if (phase === undefined) {
    return { label: "Starting scan…", elapsedMs, finalizing: false };
  }
  return {
    label: SCAN_PHASE_LABELS[phase.name],
    elapsedMs: Math.max(0, now - phase.startedAt),
    finalizing: phase.name === "policy-evaluation" || phase.name === "cleanup",
  };
}
export function phaseHeading(
  finalizing: boolean,
  comparingParent: boolean,
): string {
  if (comparingParent) {
    return finalizing
      ? "Finishing parent comparison"
      : "Preparing parent comparison";
  }
  return finalizing ? "Finalizing scan" : "Preparing scan";
}
export interface LivePhase {
  readonly label: string;
  readonly elapsedMs: number;
  readonly finalizing: boolean;
}
