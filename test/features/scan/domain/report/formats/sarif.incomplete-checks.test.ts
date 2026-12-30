import { describe, expect, it } from "vitest";
import type { CheckExecutionResult } from "../../../../../../src/core/checks/contract/adapter.js";
import { resolveConfig } from "../../../../../../src/core/configuration/profiles.js";
import type { IncompleteDisposition } from "../../../../../../src/core/findings/types.js";
import { evaluatePolicy } from "../../../../../../src/features/analysis/domain/policy.js";
import { renderJson } from "../../../../../../src/features/scan/domain/report/formats/json.js";
import { renderSarif } from "../../../../../../src/features/scan/domain/report/formats/sarif.js";
import { createReport } from "../../../../../helpers/scan-report.js";

function reportFromIncompletePolicy(
  failOnIncomplete: boolean,
  inputs: readonly {
    readonly checkId: string;
    readonly code: string;
    readonly disposition?: IncompleteDisposition;
  }[],
) {
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "recommended",
    failOnIncomplete,
  });
  const executions: readonly CheckExecutionResult[] = inputs.map((input) => ({
    result: {
      checkId: input.checkId,
      status: "incomplete",
      durationMs: 2,
      findings: [],
      ...(input.disposition === undefined
        ? {}
        : { incompleteDisposition: input.disposition }),
      error: {
        code: input.code,
        message: `${input.checkId} could not complete.`,
      },
    },
    policy: config.checks.formatting,
  }));
  const decision = evaluatePolicy(executions, config);
  return createReport({
    outcome: decision.outcome,
    exitCode: decision.exitCode,
    summary: decision.summary,
    checks: decision.results,
  });
}

describe("renderSarif", () => {
  it("maps incomplete checks to ordered invocation notifications and canonical metadata", () => {
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      baseline: null,
      changedFileCount: null,
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["mirror.example", "api.osv.dev"],
          metadata: ["versions", "package names"],
        },
      ],
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 2,
        findings: [],
      },
      checks: [
        {
          checkId: "vulnerabilities",
          target: "packages/api",
          status: "incomplete",
          incompleteDisposition: "warn",
          durationMs: 8,
          findings: [],
          error: {
            code: "OSV_UNAVAILABLE",
            message: "OSV is temporarily unavailable.",
            remediation: "Try again later.",
          },
        },
        {
          checkId: "formatting",
          status: "incomplete",
          incompleteDisposition: "block",
          durationMs: 3,
          findings: [],
          error: {
            code: "PRETTIER_FAILED",
            message: "Prettier could not parse the staged file.",
            path: "src/file name.ts",
            paths: ["src/file name.ts", "src/other.ts"],
            snapshot: "staged",
            projectPaths: ["tsconfig.json"],
            remediation: "Fix the syntax error.",
          },
        },
      ],
    });

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{
        results: unknown[];
        invocations: Array<Record<string, any>>;
      }>;
    };
    const run = document.runs[0]!;
    const invocation = run.invocations[0]!;

    expect(run.results).toEqual([]);
    expect(invocation.executionSuccessful).toBe(false);
    expect(invocation.startTimeUtc).toBe("2026-08-15T00:00:00.000Z");
    expect(invocation.properties).toEqual({
      schemaVersion: 2,
      outcome: "incomplete",
      exitCode: 2,
      mode: "index",
      baseline: null,
      target: "index",
      changedFileCount: null,
      startedAt: "2026-08-15T00:00:00.000Z",
      durationMs: 15,
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["api.osv.dev", "mirror.example"],
          metadata: ["package names", "versions"],
        },
      ],
    });
    expect(invocation.toolExecutionNotifications).toEqual([
      {
        descriptor: { id: "PRETTIER_FAILED" },
        level: "error",
        message: { text: "Prettier could not parse the staged file." },
        properties: {
          checkId: "formatting",
          errorCode: "PRETTIER_FAILED",
          disposition: "block",
          durationMs: 3,
          path: "src/file name.ts",
          paths: ["src/file name.ts", "src/other.ts"],
          snapshot: "staged",
          projectPaths: ["tsconfig.json"],
          remediation: "Fix the syntax error.",
        },
      },
      {
        descriptor: { id: "OSV_UNAVAILABLE" },
        level: "warning",
        message: { text: "OSV is temporarily unavailable." },
        properties: {
          checkId: "vulnerabilities",
          errorCode: "OSV_UNAVAILABLE",
          disposition: "warn",
          target: "packages/api",
          durationMs: 8,
          remediation: "Try again later.",
        },
      },
    ]);
  });

  it("renders a default fail-open incomplete check as a warning with warn disposition", () => {
    const report = reportFromIncompletePolicy(false, [
      { checkId: "formatting", code: "PRETTIER_FAILED" },
    ]);

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{ invocations: Array<Record<string, any>> }>;
    };
    const invocation = document.runs[0]!.invocations[0]!;

    expect(invocation).toMatchObject({
      executionSuccessful: true,
      properties: { outcome: "pass", exitCode: 0 },
      toolExecutionNotifications: [
        {
          level: "warning",
          properties: {
            checkId: "formatting",
            disposition: "warn",
          },
        },
      ],
    });
  });

  it("renders a default fail-closed incomplete check as an error with block disposition", () => {
    const report = reportFromIncompletePolicy(true, [
      { checkId: "formatting", code: "PRETTIER_FAILED" },
    ]);

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{ invocations: Array<Record<string, any>> }>;
    };
    const invocation = document.runs[0]!.invocations[0]!;

    expect(invocation).toMatchObject({
      executionSuccessful: false,
      properties: { outcome: "incomplete", exitCode: 2 },
      toolExecutionNotifications: [
        {
          level: "error",
          properties: {
            checkId: "formatting",
            disposition: "block",
          },
        },
      ],
    });
  });

  it("preserves mixed explicit block and warn dispositions through policy evaluation", () => {
    const report = reportFromIncompletePolicy(false, [
      {
        checkId: "vulnerabilities",
        code: "OSV_UNAVAILABLE",
        disposition: "warn",
      },
      {
        checkId: "formatting",
        code: "PRETTIER_FAILED",
        disposition: "block",
      },
    ]);

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{ invocations: Array<Record<string, any>> }>;
    };
    const invocation = document.runs[0]!.invocations[0]!;

    expect(invocation).toMatchObject({
      executionSuccessful: false,
      properties: { outcome: "incomplete", exitCode: 2 },
      toolExecutionNotifications: [
        {
          level: "error",
          properties: {
            checkId: "formatting",
            disposition: "block",
          },
        },
        {
          level: "warning",
          properties: {
            checkId: "vulnerabilities",
            disposition: "warn",
          },
        },
      ],
    });
  });
});

it("retains the comparison parent in JSON and SARIF incomplete notifications", () => {
  const parents = ["a".repeat(40), "b".repeat(40)];
  const report = createReport({
    outcome: "incomplete",
    exitCode: 2,
    mergeParents: parents,
    checks: parents.map((comparisonParent) => ({
      checkId: "types",
      status: "incomplete",
      durationMs: 0,
      findings: [],
      error: {
        code: "BASELINE_FAILED",
        message: "Comparison failed.",
        snapshot: "last-commit",
        comparisonParent,
      },
    })),
  });
  expect(
    JSON.parse(renderJson(report)).checks.map(
      (check: { error: { comparisonParent: string } }) =>
        check.error.comparisonParent,
    ),
  ).toEqual(parents);
  const notes = JSON.parse(renderSarif(report)).runs[0].invocations[0]
    .toolExecutionNotifications;
  expect(
    notes.map(
      (note: { properties: { comparisonParent: string } }) =>
        note.properties.comparisonParent,
    ),
  ).toEqual(parents);
});
