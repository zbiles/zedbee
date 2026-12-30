import { LIMITS } from "../../../shared/settings/limits.js";
import type { ScanEvent, ScanPhase } from "../../check-engine/index.js";
import { checkLabel } from "../../../core/catalog/check-label.js";
import { displayLabel } from "../../../shared/display-text.js";
import { SCAN_PHASE_LABELS } from "../domain/report/sections/scan-phase-labels.js";

/** Text output is also used by hooks whose stdout and stderr are captured. */
export function createTextScanProgress(write: (line: string) => void) {
  const active = new Map<string, string>();
  let phase: ScanPhase | undefined;
  let parent: string | undefined;
  const comparisons = new Map<string, string>();
  return {
    update(event: ScanEvent): void {
      const key = JSON.stringify([event.checkId, event.target]);
      if (event.type === "scan-phase") {
        phase = event.phase;
      } else if (event.type === "merge-parent") {
        parent = `parent ${event.parent} of ${event.total}`;
        phase = undefined;
        active.clear();
        comparisons.clear();
      } else if (event.type === "check-running") {
        const check = displayLabel(checkLabel(event.checkId), "check");
        const target = displayLabel(event.target, "check target");
        active.set(key, target === "." ? check : `${check} (${target})`);
      } else if (
        event.type === "check-completed" ||
        event.type === "parent-check-settled"
      ) {
        active.delete(key);
        if (event.type === "parent-check-settled")
          comparisons.set(key, event.status);
        else if (parent !== undefined) {
          parent = undefined;
          comparisons.clear();
        }
      }
    },
    start(): () => void {
      const started = performance.now();
      let interval: ReturnType<typeof setInterval> | undefined;
      const report = () => {
        const elapsed = Math.max(0, performance.now() - started);
        const details = [
          `Swarm is still scanning (${Math.floor(elapsed / 1000)}s)`,
          parent,
          active.size === 0
            ? phase === undefined
              ? undefined
              : SCAN_PHASE_LABELS[phase]
            : [...active.values()].slice(0, 2).join(", ") +
              (active.size > 2 ? ` +${active.size - 2} more` : ""),
        ];
        if (parent !== undefined && comparisons.size > 0) {
          const totals = new Map<string, number>();
          for (const status of comparisons.values())
            totals.set(status, (totals.get(status) ?? 0) + 1);
          details.push(
            [...totals]
              .map(([status, count]) => `${count} ${status.toLowerCase()}`)
              .join(", "),
          );
        }
        try {
          write(
            details.filter((detail) => detail !== undefined).join(" · ") + "\n",
          );
        } catch {
          // Progress output is advisory.
        }
      };
      const timer = setTimeout(() => {
        report();
        interval = setInterval(report, LIMITS.terminal.progressIntervalMs);
        interval.unref();
      }, LIMITS.terminal.progressDelayMs);
      timer.unref();
      return () => {
        clearTimeout(timer);
        if (interval !== undefined) clearInterval(interval);
      };
    },
  };
}
