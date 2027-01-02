import type { ScanEvent, ScanPhase } from "#src/features/check-engine/index.js";
import { checkLabel } from "#src/core/catalog/check-label.js";
import { displayLabel } from "#src/shared/display-text.js";
import { SCAN_PHASE_LABELS } from "#src/features/scan/domain/report/sections/scan-phase-labels.js";

const NAMED_CHECKS = 2;

function runningCheckLabel(
  event: Extract<ScanEvent, { type: "check-running" }>,
): string {
  const check = displayLabel(checkLabel(event.checkId), "check");
  const target = displayLabel(event.target, "check target");
  return target === "." ? check : `${check} (${target})`;
}

/** Names the first few running checks and counts the rest. */
function runningChecksText(labels: readonly string[]): string {
  const more = labels.length - NAMED_CHECKS;
  return (
    labels.slice(0, NAMED_CHECKS).join(", ") +
    (more > 0 ? ` +${more} more` : "")
  );
}

function statusCountsText(statuses: Iterable<string>): string {
  const totals = new Map<string, number>();
  for (const status of statuses)
    totals.set(status, (totals.get(status) ?? 0) + 1);
  return [...totals]
    .map(([status, count]) => `${count} ${status.toLowerCase()}`)
    .join(", ");
}

/** What a scan is doing now, as one line of text. */
export class TextProgress {
  readonly #running = new Map<string, string>();
  /** Checks already settled against the current merge parent. */
  readonly #settled = new Map<string, string>();
  #phase: ScanPhase | undefined;
  #parent: string | undefined;

  update(event: ScanEvent): void {
    const key = JSON.stringify([event.checkId, event.target]);
    switch (event.type) {
      case "scan-phase":
        this.#phase = event.phase;
        return;
      case "merge-parent":
        this.#parent = `parent ${event.parent} of ${event.total}`;
        this.#phase = undefined;
        this.#running.clear();
        this.#settled.clear();
        return;
      case "check-running":
        this.#running.set(key, runningCheckLabel(event));
        return;
      case "parent-check-settled":
        this.#running.delete(key);
        this.#settled.set(key, event.status);
        return;
      case "check-completed":
        this.#running.delete(key);
        // Final results follow the last parent, so its progress is over.
        this.#parent = undefined;
        this.#settled.clear();
    }
  }

  line(elapsedMs: number): string {
    const details = [
      `Swarm is still scanning (${Math.floor(elapsedMs / 1000)}s)`,
      this.#parent,
      this.#activity(),
      this.#parent !== undefined && this.#settled.size > 0
        ? statusCountsText(this.#settled.values())
        : undefined,
    ];
    return details.filter((detail) => detail !== undefined).join(" · ");
  }

  #activity(): string | undefined {
    if (this.#running.size > 0)
      return runningChecksText([...this.#running.values()]);
    return this.#phase === undefined
      ? undefined
      : SCAN_PHASE_LABELS[this.#phase];
  }
}
