import { LIMITS } from "#src/shared/settings/limits.js";
import type { ScanEvent } from "#src/features/check-engine/index.js";
import { TextProgress } from "../state/live/text-progress.js";

/** Text output is also used by hooks whose stdout and stderr are captured. */
export function createTextScanProgress(write: (line: string) => void) {
  const progress = new TextProgress();
  return {
    update(event: ScanEvent): void {
      progress.update(event);
    },
    start(): () => void {
      const started = performance.now();
      let interval: ReturnType<typeof setInterval> | undefined;
      const report = () => {
        const elapsed = Math.max(0, performance.now() - started);
        try {
          write(`${progress.line(elapsed)}\n`);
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
