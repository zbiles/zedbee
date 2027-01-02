import {
  performanceTelemetrySchema,
  INCOMPLETE_CODES,
  isTelemetryCheckId,
  type ScanPerformanceTelemetry,
} from "../contract/schema.js";
import type { ScanPerformanceSummary } from "#src/core/performance/scan-performance.js";
import type { ScanReport } from "#src/features/reports/index.js";
type ChangedFileBucket = ScanPerformanceTelemetry["changed_file_count_bucket"];
type IncompleteReason = ScanPerformanceTelemetry["incomplete_reasons"][number];
function incompleteReasonKey(
  checkId: string,
  code: IncompleteReason["code"],
): string {
  return `${checkId}:${code}`;
}
function changedFileBucket(
  count: number | null | undefined,
): ChangedFileBucket {
  if (count === undefined || count === null) return "unknown";
  if (count === 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  return count <= 100 ? "21-100" : "101+";
}
function isIncompleteCode(value: string): value is IncompleteReason["code"] {
  return (INCOMPLETE_CODES as readonly string[]).includes(value);
}
function incompleteReasons(
  checks: ScanReport["checks"],
): Map<string, IncompleteReason> {
  const reasons = new Map<string, IncompleteReason>();
  for (const check of checks) {
    if (check.status !== "incomplete") continue;
    const check_id = isTelemetryCheckId(check.checkId)
      ? check.checkId
      : "zedbee";
    const reported = check.error?.code ?? "";
    const code = isIncompleteCode(reported) ? reported : "other";
    const key = incompleteReasonKey(check_id, code);
    const row = reasons.get(key) ?? { check_id, code, count: 0 };
    row.count = Math.min(1000000, row.count + 1);
    reasons.set(key, row);
  }
  return reasons;
}
export function summarizeScanPerformance(
  summary: ScanPerformanceSummary | undefined,
  report: Pick<ScanReport, "checks"> & { changedFileCount?: number | null },
): ScanPerformanceTelemetry {
  const reasons = incompleteReasons(report.checks);
  return performanceTelemetrySchema.parse({
    performance_version: 1,
    performance_status: summary
      ? summary.partial
        ? "partial"
        : "complete"
      : "unavailable",
    changed_file_count_bucket: changedFileBucket(report.changedFileCount),
    change_category: summary?.changeCategory ?? "unknown",
    execution_mode: summary?.executionMode ?? "unknown",
    ...(summary?.workerCount === undefined
      ? {}
      : { worker_count: summary.workerCount }),
    check_performance:
      summary?.checks.filter(({ check_id }) => isTelemetryCheckId(check_id)) ??
      [],
    incomplete_reasons: [...reasons.values()].slice(0, 26),
    incomplete_reasons_omitted: Math.max(0, reasons.size - 26),
  });
}
