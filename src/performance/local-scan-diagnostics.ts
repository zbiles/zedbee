import { LIMITS } from "../settings/limits.js";
import { CHECK_IDS } from "../catalog/check-ids.js";
import {
  SCAN_CHANGE_CATEGORIES,
  SCAN_EXECUTION_MODES,
  SCAN_PERFORMANCE_OVERHEADS,
  SCAN_PERFORMANCE_PHASES,
  SCAN_WORKER_COUNTS,
  type CheckPerformance,
  type ScanPerformanceSummary,
} from "./scan-performance.js";

export interface LocalScanDiagnostics {
  readonly schemaVersion: 1;
  readonly scope: "scan-run";
  readonly swarmVersion: string;
  readonly performance: ScanPerformanceSummary;
}

const CHECK_PERFORMANCE_REQUIRED_FIELDS = [
  "check_id",
  "task_count",
  "elapsed_sum_ms",
  "elapsed_max_ms",
  "cache_hits",
  "cache_misses",
  "cache_bypasses",
] as const;

const CHECK_PERFORMANCE_OPTIONAL_FIELDS = [
  "queue_sum_ms",
  "queue_max_ms",
  "worker_sum_ms",
  "worker_max_ms",
] as const;

function record(value: unknown): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new TypeError("Invalid local scan diagnostics");
  for (const key of Reflect.ownKeys(value))
    if (
      typeof key !== "string" ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, "value")
    )
      throw new TypeError("Invalid diagnostic fields");
  return value as Record<string, unknown>;
}

function keys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(
      (key) => !required.includes(key) && !optional.includes(key),
    )
  )
    throw new TypeError("Invalid diagnostic fields");
}

function duration(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > LIMITS.telemetry.durationMs
  )
    throw new TypeError("Invalid diagnostic duration");
  return value;
}

function count(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > LIMITS.telemetry.count
  )
    throw new TypeError("Invalid diagnostic count");
  return value;
}

function timings(
  value: unknown,
  allowed: readonly string[],
): Record<string, number> {
  const input = record(value);
  keys(input, [], allowed);
  return Object.freeze(
    Object.fromEntries(
      Object.keys(input)
        .sort()
        .map((key) => [key, duration(input[key])]),
    ),
  );
}

function isOneOf<T extends string | number>(
  value: unknown,
  allowed: readonly T[],
): value is T {
  return (allowed as readonly unknown[]).includes(value);
}

function checkPerformance(value: unknown): CheckPerformance {
  const row = record(value);
  keys(
    row,
    CHECK_PERFORMANCE_REQUIRED_FIELDS,
    CHECK_PERFORMANCE_OPTIONAL_FIELDS,
  );
  if (!isOneOf(row.check_id, CHECK_IDS))
    throw new TypeError("Invalid diagnostic check identity");
  const result: CheckPerformance = {
    check_id: row.check_id,
    task_count: count(row.task_count),
    elapsed_sum_ms: duration(row.elapsed_sum_ms),
    elapsed_max_ms: duration(row.elapsed_max_ms),
    cache_hits: count(row.cache_hits),
    cache_misses: count(row.cache_misses),
    cache_bypasses: count(row.cache_bypasses),
  };
  for (const key of CHECK_PERFORMANCE_OPTIONAL_FIELDS)
    if (Object.hasOwn(row, key))
      Object.assign(result, { [key]: duration(row[key]) });
  return Object.freeze(result);
}

function scanPerformance(value: unknown): ScanPerformanceSummary {
  const input = record(value);
  keys(
    input,
    ["checks", "partial", "executionMode", "phases", "overhead"],
    ["changeCategory", "workerCount"],
  );
  const { partial, executionMode, changeCategory, workerCount } = input;
  if (
    typeof partial !== "boolean" ||
    !isOneOf(executionMode, SCAN_EXECUTION_MODES) ||
    !Array.isArray(input.checks) ||
    input.checks.length > CHECK_IDS.length ||
    (workerCount !== undefined && !isOneOf(workerCount, SCAN_WORKER_COUNTS)) ||
    (changeCategory !== undefined &&
      !isOneOf(changeCategory, SCAN_CHANGE_CATEGORIES))
  )
    throw new TypeError("Invalid scan diagnostic performance");
  const checks = input.checks.map(checkPerformance);
  if (new Set(checks.map((check) => check.check_id)).size !== checks.length)
    throw new TypeError("Invalid diagnostic check identity");
  return Object.freeze({
    checks: Object.freeze(checks) as unknown as CheckPerformance[],
    partial,
    executionMode,
    ...(changeCategory === undefined ? {} : { changeCategory }),
    ...(workerCount === undefined ? {} : { workerCount }),
    phases: timings(input.phases, SCAN_PERFORMANCE_PHASES),
    overhead: timings(input.overhead, SCAN_PERFORMANCE_OVERHEADS),
  });
}

/** A source-free local observer boundary. Never copy arbitrary report fields. */
export function sanitizeLocalScanDiagnostics(
  value: unknown,
): LocalScanDiagnostics {
  const input = record(value);
  keys(input, ["schemaVersion", "scope", "swarmVersion", "performance"]);
  if (
    input.schemaVersion !== 1 ||
    input.scope !== "scan-run" ||
    typeof input.swarmVersion !== "string" ||
    input.swarmVersion.length > 64 ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/u.test(
      input.swarmVersion,
    )
  )
    throw new TypeError("Invalid scan diagnostic identity");
  return Object.freeze({
    schemaVersion: 1,
    scope: "scan-run",
    swarmVersion: input.swarmVersion,
    performance: scanPerformance(input.performance),
  });
}

/** Bad optional metrics never replace the canonical scan outcome. */
export function localScanDiagnostics(
  value: unknown,
): LocalScanDiagnostics | undefined {
  try {
    return sanitizeLocalScanDiagnostics(value);
  } catch {
    return undefined;
  }
}
