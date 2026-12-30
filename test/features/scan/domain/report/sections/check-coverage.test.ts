import { expect, it } from "vitest";
import {
  allowedScanDetail,
  checkCoverage,
  scanOutcomeHeading,
  scanOutcomeDetail,
} from "../../../../../../src/features/scan/domain/report/sections/check-coverage.js";
import { createReport } from "../../../../../helpers/scan-report.js";
it("distinguishes skipped work and empty execution from successful checks", () => {
  const checks = [
    {
      checkId: "types",
      status: "skipped" as const,
      durationMs: 0,
      findings: [],
      skipReason: "Not applicable",
    },
  ];
  expect(checkCoverage(createReport({ checks }))).toEqual({
    completed: 0,
    skipped: 1,
    incomplete: 0,
  });
  expect(allowedScanDetail(createReport({ checks }))).toBe(
    "No applicable checks for the staged changes. Commit allowed.",
  );
  expect(allowedScanDetail(createReport({ checks: [] }))).toBe(
    "No checks ran for the selected changes. Commit allowed.",
  );
  expect(
    allowedScanDetail(
      createReport({
        summary: {
          passed: 0,
          warnings: 1,
          failed: 0,
          incomplete: 0,
          findings: [],
        },
      }),
    ),
  ).not.toContain("All checks passed");
});
it("counts workspace executions independently from passed results", () => {
  const report = createReport({
    checks: [
      {
        checkId: "types",
        target: "a",
        status: "completed",
        durationMs: 1,
        findings: [],
      },
      {
        checkId: "types",
        target: "b",
        status: "completed",
        durationMs: 1,
        findings: [],
      },
      {
        checkId: "lint",
        status: "incomplete",
        durationMs: 1,
        findings: [],
        incompleteDisposition: "warn",
      },
    ],
  });
  expect(checkCoverage(report)).toEqual({
    completed: 2,
    skipped: 0,
    incomplete: 1,
  });
  expect(allowedScanDetail(report)).not.toContain("All checks passed");
});
it("preserves base and empty input wording", () => {
  const checks = [
    {
      checkId: "types",
      status: "skipped" as const,
      durationMs: 0,
      findings: [],
      skipReason: "Not applicable",
    },
  ];
  expect(allowedScanDetail(createReport({ checks, mode: "base" }))).toBe(
    "No applicable checks for the selected committed changes. Scan passed.",
  );
  expect(
    allowedScanDetail(createReport({ checks: [], changedFileCount: 0 })),
  ).toBe("No staged changes. Commit allowed.");
});

it.each([
  ["pass", "SCAN PASSED"],
  ["blocked", "SCAN BLOCKED"],
  ["incomplete", "SCAN INCOMPLETE"],
] as const)(
  "describes a committed %s without predicting a commit",
  (outcome, heading) => {
    const report = createReport({ mode: "base", outcome });
    expect(scanOutcomeHeading(report)).toBe(heading);
    expect(scanOutcomeDetail(report)).not.toMatch(/Commit (blocked|allowed)/u);
  },
);

it("names the sole completed check and discloses skipped coverage", () => {
  const report = createReport({
    checks: [
      { checkId: "secrets", status: "completed", durationMs: 1, findings: [] },
      {
        checkId: "lint",
        status: "skipped",
        durationMs: 0,
        findings: [],
        skipReason: "Python is not supported",
      },
    ],
  });
  expect(allowedScanDetail(report)).toBe(
    "Secrets passed. Other checks were skipped. Commit allowed.",
  );
});

it("summarizes the first staged blocker from every failing check", async () => {
  const { blockedFindingLines } =
    await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
  const { createFinding } =
    await import("../../../../../helpers/scan-report.js");
  const findings = [
    createFinding({ check: "lint", rule: "no-unused-vars" }),
    createFinding({ check: "formatting", rule: "prettier" }),
    createFinding({ check: "lint", rule: "other" }),
    createFinding({ check: "structuralSecurity", rule: "direct-eval" }),
  ];
  const report = createReport({
    outcome: "blocked",
    summary: { passed: 0, warnings: 0, failed: 4, incomplete: 0, findings },
  });
  const output = blockedFindingLines(report, findings, 100).join("\n");
  expect(output).toContain("Lint · no-unused-vars");
  expect(output).toContain("Formatting · prettier");
  expect(output).toContain("Structural security · direct-eval");
  expect(output).toContain("1 more blocking finding");
});

it("reports no checks ran instead of a zero-passed headline", async () => {
  const { scanResultCountLine } =
    await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
  expect(
    scanResultCountLine(
      createReport({
        checks: [],
        summary: {
          passed: 0,
          warnings: 0,
          failed: 0,
          incomplete: 0,
          findings: [],
        },
      }),
      false,
    ),
  ).toContain("No checks ran");
});

it("distinguishes incomplete attempts from checks that did not run", async () => {
  const { scanResultCountLine } =
    await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
  const report = createReport({
    outcome: "incomplete",
    checks: [
      { checkId: "types", status: "incomplete", durationMs: 2, findings: [] },
    ],
    summary: { passed: 0, warnings: 0, failed: 0, incomplete: 1, findings: [] },
  });
  expect(scanResultCountLine(report, true)).toContain("No checks completed");
});

it("preserves a canonical passed count when check records are incomplete", async () => {
  const { scanResultCountLine } =
    await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
  const report = createReport({
    checks: [
      { checkId: "types", status: "incomplete", durationMs: 1, findings: [] },
    ],
    summary: { passed: 4, warnings: 0, failed: 0, incomplete: 1, findings: [] },
  });
  expect(scanResultCountLine(report, true)).toContain("4 passed");
});
