import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import {
  INCOMPLETE_CODES,
  TELEMETRY_CHECK_IDS,
} from "../../../../src/features/telemetry/contract/schema.js";
import { expect, test } from "vitest";
import { summarizeScanPerformance } from "../../../../src/features/telemetry/domain/performance-summary.js";
import { ScanPerformanceRecorder } from "../../../../src/core/performance/scan-performance.js";
import { performanceTelemetrySchema } from "../../../../src/features/telemetry/contract/schema.js";
test("bounds workspace aggregates and removes unknown failure text", () => {
  const r = new ScanPerformanceRecorder();
  for (let i = 0; i < 1000; i++)
    r.record({ checkId: "types", kind: "elapsed", durationMs: 5 });
  const p = summarizeScanPerformance(r.snapshot(), {
    changedFileCount: 3,
    checks: [
      {
        checkId: "types",
        status: "incomplete",
        error: { code: "/private/project secret", message: "secret" },
      },
    ],
  } as never);
  expect(p.check_performance).toHaveLength(1);
  expect(p.check_performance[0]?.task_count).toBe(1000);
  expect(p.changed_file_count_bucket).toBe("2-5");
  expect(p.incomplete_reasons[0]?.code).toBe("other");
  expect(JSON.stringify(p)).not.toContain("secret");
  expect(performanceTelemetrySchema.safeParse(p).success).toBe(true);
  expect(
    performanceTelemetrySchema.safeParse({ ...p, path: "private" }).success,
  ).toBe(false);
});

test("failed discovery reports an unknown count rather than a large workload", () => {
  expect(
    summarizeScanPerformance(undefined, { changedFileCount: null, checks: [] })
      .changed_file_count_bucket,
  ).toBe("unknown");
});

test("accounts explicitly for every current local check in the external allowlist", () => {
  expect(new Set(CHECK_IDS)).toEqual(new Set(TELEMETRY_CHECK_IDS));
});

test.each([
  [0, "0"],
  [1, "1"],
  [2, "2-5"],
  [5, "2-5"],
  [6, "6-20"],
  [20, "6-20"],
  [21, "21-100"],
  [100, "21-100"],
  [101, "101+"],
])("puts %s changed files in the %s group", (changedFileCount, bucket) => {
  expect(
    summarizeScanPerformance(undefined, { changedFileCount, checks: [] })
      .changed_file_count_bucket,
  ).toBe(bucket);
});

test("counts why checks were incomplete, and only those", () => {
  const check = (checkId: string, status: string, code?: string) => ({
    checkId,
    status,
    ...(code ? { error: { code, message: "private" } } : {}),
  });
  const summary = summarizeScanPerformance(undefined, {
    checks: [
      check("types", "incomplete", "TYPESCRIPT_PROJECT_MISMATCH"),
      check("types", "incomplete", "TYPESCRIPT_PROJECT_MISMATCH"),
      check("types", "completed"),
      check("workspace-inspection", "incomplete", "CHECK_DISPATCH_FAILED"),
    ],
  } as never);
  expect(summary.performance_status).toBe("unavailable");
  expect(summary.incomplete_reasons).toEqual([
    { check_id: "types", code: "TYPESCRIPT_PROJECT_MISMATCH", count: 2 },
    { check_id: "zedbee", code: "CHECK_DISPATCH_FAILED", count: 1 },
  ]);
  expect(summary.incomplete_reasons_omitted).toBe(0);
});

test("says how many reasons did not fit", () => {
  const checks = TELEMETRY_CHECK_IDS.flatMap((checkId) =>
    INCOMPLETE_CODES.slice(0, 3).map((code) => ({
      checkId,
      status: "incomplete",
      error: { code, message: "private" },
    })),
  );
  const summary = summarizeScanPerformance(undefined, { checks } as never);
  expect(summary.incomplete_reasons).toHaveLength(26);
  expect(summary.incomplete_reasons_omitted).toBe(13);
});
