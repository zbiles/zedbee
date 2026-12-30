import type { ThemeTone } from "../../../../shared/ui/theme.js";
import type { LiveStatus } from "./check-status.js";
import type { ScanProgress } from "./progress.js";

export type StatusCounts = Readonly<Record<LiveStatus, number>>;
export function countStatuses({ states }: ScanProgress): StatusCounts {
  const counts: Record<LiveStatus, number> = {
    QUEUED: 0,
    RUNNING: 0,
    PASS: 0,
    WARN: 0,
    FAIL: 0,
    SKIPPED: 0,
    INCOMPLETE: 0,
  };
  for (const { status } of states.values()) counts[status] += 1;
  return counts;
}
export function barTone(counts: StatusCounts): ThemeTone {
  if (counts.FAIL > 0) return "failure";
  if (counts.WARN > 0 || counts.INCOMPLETE > 0) return "warning";
  return counts.PASS === 0 && counts.SKIPPED > 0 ? "muted" : "pass";
}
