import { describe, expect, it } from "vitest";
import { rangeCoverageSummaries } from "../../../../../../src/features/scan/domain/report/sections/check-coverage.js";
import { coverageEvidence } from "../../../../../../src/core/findings/coverage-evidence.js";
import type { ScanReport } from "../../../../../../src/features/reports/contract/scan-report.js";

function report(checks: ScanReport["checks"]): ScanReport {
  return {
    mode: "base",
    changedFileCount: 1,
    changedPaths: ["src/x.ts"],
    checks,
  } as unknown as ScanReport;
}

describe("committed range coverage", () => {
  it("distinguishes changed paths, selected analyzer inputs, and broad triggers", () => {
    const lines = rangeCoverageSummaries(
      report([
        {
          checkId: "types",
          status: "completed",
          durationMs: 1,
          findings: [],
          coverageEvidence: coverageEvidence("selected", [
            "src/x.ts",
            "src/dependent.ts",
          ]),
        },
        {
          checkId: "lint",
          status: "completed",
          durationMs: 1,
          findings: [],
          scopeReason: "inputs",
          coverageEvidence: coverageEvidence("trigger", ["tsconfig.json"]),
        },
        {
          checkId: "secrets",
          status: "skipped",
          durationMs: 0,
          findings: [],
          skipReason: "Disabled",
        },
      ]),
    ).join("\n");
    expect(lines).toContain('Changed range paths: "src/x.ts"');
    expect(lines).toContain("Check scope:");
    expect(lines).toContain(
      "Type diagnostics for affected files and their dependents.",
    );
    expect(lines).toContain(
      'Selected paths (baseline and target): "src/dependent.ts", "src/x.ts"',
    );
    expect(lines).toContain(
      'Changed files that can affect others: "tsconfig.json"',
    );
    expect(lines.match(/Changed files that can affect others/g)).toHaveLength(
      1,
    );
    expect(lines).toContain("skipped; coverage is not complete");
  });
  it("labels cached results and preserves old broad-scope records", () => {
    const cached = rangeCoverageSummaries(
      report([
        {
          checkId: "types",
          status: "completed",
          durationMs: 0,
          findings: [],
          coverageEvidence: { kind: "cached", paths: [], total: 0 },
        },
      ]),
    ).join("\n");
    expect(cached).toContain("Cached.");
    expect(cached).toContain(
      "Run again with --no-cache to list selected paths for cached checks, where available.",
    );
    const old = {
      ...report([
        {
          checkId: "types",
          status: "completed",
          durationMs: 0,
          findings: [],
          scopeReason: "inputs",
        },
      ]),
      changedPaths: undefined,
    } as unknown as ScanReport;
    expect(rangeCoverageSummaries(old).join("\n")).toContain("Whole workspace");
  });
  it("bounds and safely omits unrepresentable selected names", () => {
    const evidence = coverageEvidence("selected", [
      ...Array.from({ length: 11 }, (_, i) => `src/${i}.ts`),
      "src/unsafe\n.ts",
    ]);
    expect(evidence.total).toBe(12);
    expect(evidence.paths).toHaveLength(10);
    expect(evidence.paths).not.toContain("src/unsafe\n.ts");
  });
});

describe("staged broad scope explanations", () => {
  it("shows bounded escaped trigger paths for completed and incomplete checks", async () => {
    const { broadScopeSummaries } =
      await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
    const lines = broadScopeSummaries([
      {
        checkId: "lint",
        status: "incomplete",
        durationMs: 0,
        findings: [],
        scopeReason: "inputs",
        coverageEvidence: coverageEvidence("trigger", [
          "tsconfig.json",
          "src/a\n.ts",
        ]),
      },
      {
        checkId: "types",
        status: "completed",
        durationMs: 1,
        findings: [],
        scopeReason: "inputs",
        coverageEvidence: { kind: "cached", paths: [], total: 0 },
      },
      {
        checkId: "lint",
        status: "completed",
        durationMs: 1,
        findings: [],
        scopeReason: "policy",
        coverageEvidence: coverageEvidence("trigger", ["ignored.json"]),
      },
    ]).join("\n");
    expect(lines).toContain(
      'Changed files that can affect others: "tsconfig.json", +1 more',
    );
    expect(lines).toContain("--no-cache");
    expect(lines).not.toContain("ignored.json");
    expect(lines).not.toContain("src/a\n.ts");
  });
});

it("gives one reason once for every check that shares it", async () => {
  const { broadScopeSummaries } =
    await import("../../../../../../src/features/scan/domain/report/sections/check-coverage.js");
  const check = (checkId: string, path: string) => ({
    checkId,
    target: "app",
    status: "completed" as const,
    durationMs: 1,
    findings: [],
    scopeReason: "inputs" as const,
    coverageEvidence: coverageEvidence("trigger", [path]),
  });
  const reason =
    "Whole workspace, because a changed file can affect any other file in it.";
  expect(
    broadScopeSummaries([
      check("lint", "tsconfig.json"),
      check("types", "tsconfig.json"),
      check("deadCode", "package.json"),
    ]),
  ).toEqual([
    `Lint (app), TypeScript (app): ${reason}`,
    '  Changed files that can affect others: "tsconfig.json"',
    `Dead code (app): ${reason}`,
    '  Changed files that can affect others: "package.json"',
  ]);
});
