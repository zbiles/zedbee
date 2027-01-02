import { expect, it } from "vitest";
import { LIMITS } from "../../../src/shared/settings/limits.js";
import { localScanDiagnostics } from "../../../src/core/performance/local-scan-diagnostics.js";
import { ScanPerformanceRecorder } from "../../../src/core/performance/scan-performance.js";
import { ZEDBEE_VERSION } from "../../../src/shared/package-version.js";
import { renderJson } from "../../../src/features/scan/domain/report/formats/json.js";
import { runScan } from "../../../src/features/scan/domain/run-scan.js";
import { createReport } from "../../helpers/scan-report.js";
import { createGitRepository } from "../../helpers/git-repository.js";
import { CHECK_IDS } from "../../../src/core/catalog/check-ids.js";

it("keeps elapsed, queue and worker time apart", () => {
  const recorder = new ScanPerformanceRecorder();
  recorder.record({ checkId: "types", kind: "elapsed", durationMs: 150 });
  recorder.record({ checkId: "types", kind: "queue", durationMs: 100 });
  recorder.record({ checkId: "types", kind: "worker", durationMs: 20 });
  const diagnostics = localScanDiagnostics(recorder.snapshot());
  expect(diagnostics.performance.checks).toMatchObject([
    {
      check_id: "types",
      elapsed_sum_ms: 150,
      queue_sum_ms: 100,
      worker_sum_ms: 20,
    },
  ]);
  expect(JSON.parse(renderJson(createReport({ diagnostics })))).toHaveProperty(
    "diagnostics",
    diagnostics,
  );
  expect(JSON.parse(renderJson(createReport()))).not.toHaveProperty(
    "diagnostics",
  );
});

it("records only names and times that it knows", () => {
  const recorder = new ScanPerformanceRecorder();
  recorder.phase("/private-marker", 1);
  recorder.record({
    checkId: "private-marker",
    kind: "elapsed",
    durationMs: 1,
  });
  recorder.record({ checkId: "types", kind: "queue", durationMs: Infinity });
  expect(recorder.snapshot()).toEqual({
    checks: [],
    partial: true,
    executionMode: "none",
    phases: {},
    overhead: {},
  });
});

it("limits what it adds up", () => {
  const recorder = new ScanPerformanceRecorder();
  const most = LIMITS.telemetry.durationMs;
  for (const kind of ["elapsed", "service"] as const)
    for (let round = 0; round < 2; round += 1)
      recorder.record({ checkId: "types", kind, durationMs: most });
  const { checks, overhead } = recorder.snapshot();
  expect(checks[0]?.elapsed_sum_ms).toBe(most);
  expect(overhead).toEqual({ service: most });
});

it.each(["contextual", "source-free"] as const)(
  "attaches runtime diagnostics without a telemetry observer in %s mode",
  async (diagnosticMessages) => {
    const repo = await createGitRepository();
    await repo.write("package.json", '{"name":"fixture"}');
    await repo.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        checks: Object.fromEntries(CHECK_IDS.map((id) => [id, "off"])),
      }),
    );
    await repo.commitAll("baseline");
    await repo.write("notes.md", "private-source-marker");
    await repo.git(["add", "notes.md"]);
    const report = await runScan({
      repositoryRoot: repo.root,
      diagnosticMessages,
      cache: false,
    });
    expect(report.outcome).toBe("pass");
    expect(report.diagnostics).toMatchObject({
      schemaVersion: 1,
      scope: "scan-run",
      swarmVersion: ZEDBEE_VERSION,
      performance: { partial: false, executionMode: "none", checks: [] },
    });
    expect(JSON.stringify(report.diagnostics)).not.toContain(
      "private-source-marker",
    );
    const observed = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      onPerformanceSummary() {
        throw Error("observer-marker");
      },
    });
    expect(observed.outcome).toBe("pass");
    expect(observed.diagnostics).toBeDefined();
  },
);

it("marks an aborted scan's observer data partial without inventing a completed report", async () => {
  let summary: unknown;
  await expect(
    runScan({
      repositoryRoot: "/unused",
      cache: false,
      signal: AbortSignal.abort(),
      onPerformanceSummary: (value) => {
        summary = value;
      },
    }),
  ).rejects.toBeDefined();
  expect(summary).toMatchObject({
    partial: true,
    executionMode: "none",
    checks: [],
  });
});

it("marks an incomplete configuration scan partial and keeps diagnostic metadata safe", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"fixture"}');
  await repo.commitAll("baseline");
  await repo.write(".zedbeerc.jsonc", '{ "private-source-marker":');
  await repo.git(["add", ".zedbeerc.jsonc"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.outcome).toBe("incomplete");
  expect(report.diagnostics?.performance.partial).toBe(true);
  expect(JSON.stringify(report.diagnostics)).not.toContain(
    "private-source-marker",
  );
});
