import { describe, expect, it } from "vitest";
import { ZEDBEE_VERSION } from "../../../../../../src/shared/package-version.js";
import { renderJson } from "../../../../../../src/features/scan/domain/report/formats/json.js";
import { renderSarif } from "../../../../../../src/features/scan/domain/report/formats/sarif.js";
import { renderText } from "../../../../../../src/features/scan/domain/report/formats/text.js";
import { EMPTY_AGENT_GUIDANCE } from "../../../../../../src/core/configuration/agent-guidance.js";
import {
  createFinding,
  createReport,
} from "../../../../../helpers/scan-report.js";

describe("renderSarif", () => {
  it("exposes managed fix commands as result metadata without SARIF patches", () => {
    const finding = createFinding({
      check: "lint",
      automaticFix: {
        available: true,
        command: ["npx", "--no-install", "zedbee", "fix", "lint"],
        scope: "finding",
        writes: "working-tree",
        stagesChanges: false,
      },
    });
    const document = JSON.parse(
      renderSarif(
        createReport({
          summary: {
            passed: 0,
            warnings: 0,
            failed: 1,
            incomplete: 0,
            findings: [finding],
          },
        }),
      ),
    ) as {
      runs: Array<{
        results: Array<{ properties: Record<string, unknown> }>;
      }>;
    };
    const result = document.runs[0]?.results[0];

    expect(result?.properties).toMatchObject({
      "zedbee/automaticFixCommand": [
        "npx",
        "--no-install",
        "zedbee",
        "fix",
        "lint",
      ],
      "zedbee/automaticFixScope": "finding",
      "zedbee/automaticFixWrites": "working-tree",
      "zedbee/automaticFixStagesChanges": false,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /artifactChanges|replacement|baseSource|sourceText/u,
    );
  });

  it("renders a deterministic SARIF 2.1.0 document envelope", () => {
    const report = createReport({
      presentationPolicy: {
        terminalFindingLimit: "all",
        temporaryReportMaxAge: "7d",
        persistSourceExcerpts: true,
        agentGuidance: EMPTY_AGENT_GUIDANCE,
      },
    });
    const first = renderSarif(report);
    const second = renderSarif(report);
    const document = JSON.parse(first) as Record<string, unknown>;

    expect(first).toBe(second);
    expect(first).not.toContain("presentationPolicy");
    expect(document).toMatchObject({
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "Zedbee",
              semanticVersion: ZEDBEE_VERSION,
              informationUri: "https://github.com/zbiles/Zedbee",
              rules: [],
            },
          },
          results: [],
        },
      ],
    });
    expect(first.endsWith("\n")).toBe(false);
  });

  it("defensively removes invalid committed source identity from invocation properties", () => {
    const unsafeBase = `topic\u2028hidden`;
    const document = JSON.parse(
      renderSarif(
        createReport({
          mode: "base",
          baseline: "not-an-object-id",
          target: "also-not-an-object-id",
          requestedBase: unsafeBase,
          outcome: "incomplete",
          exitCode: 2,
        }),
      ),
    ) as {
      runs: Array<{
        invocations: Array<{ properties: Record<string, unknown> }>;
      }>;
    };
    const properties = document.runs[0]!.invocations[0]!.properties;

    expect(properties).toMatchObject({
      mode: "base",
      baseline: null,
      target: null,
    });
    expect(properties).not.toHaveProperty("requestedBase");
    expect(JSON.stringify(document)).not.toContain(unsafeBase);
    expect(JSON.stringify(document)).not.toContain("not-an-object-id");
  });

  it("maps every finding to deterministic rules, levels, locations, and properties", () => {
    const error = createFinding({
      id: "finding-error",
      check: "types",
      rule: "2322",
      severity: "error",
      message: "Type 'string' is not assignable to type 'number'.",
      location: {
        file: "packages/app/src/file name.ts",
        startLine: 12,
        startColumn: 5,
        endLine: 14,
        endColumn: 9,
      },
      sourceExcerpt: {
        line: 12,
        text: "const answer: number = 'forty-two';",
        redacted: false,
        truncated: true,
      },
      remediation: "Assign a number instead.",
      attribution: {
        kind: "range-overlap",
        staged: true,
        evidence: ["target line 14", "target line 12"],
      },
    });
    const info = createFinding({
      id: "finding-info",
      check: "formatting",
      rule: "prettier",
      severity: "info",
      message: "Formatting differs.",
      location: { file: "src/format.ts", startLine: 2 },
    });
    const warning = createFinding({
      id: "finding-warning",
      check: "lint",
      rule: "no-alert",
      severity: "warning",
      message: "Unexpected alert.",
      location: { file: "src/alert.ts", startLine: 7, startColumn: 3 },
      sourceExcerpt: {
        line: 7,
        redacted: true,
        truncated: false,
      },
      remediation: "Use the notification service.",
    });
    const duplicateRule = createFinding({
      id: "finding-error-2",
      check: "types",
      rule: "2322",
      severity: "error",
      message: "A second type mismatch.",
      location: { file: "packages/app/src/another.ts", startLine: 1 },
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 2,
        failed: 2,
        incomplete: 0,
        findings: [error, warning, duplicateRule, info],
      },
      checks: [],
    });

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{
        tool: { driver: { rules: Array<Record<string, unknown>> } };
        results: Array<Record<string, any>>;
      }>;
    };
    const run = document.runs[0]!;

    expect(run.tool.driver.rules).toEqual([
      {
        id: "formatting/prettier",
        shortDescription: { text: "Formatting: prettier" },
        properties: { checkId: "formatting", ruleId: "prettier" },
      },
      {
        id: "lint/no-alert",
        shortDescription: { text: "Lint: no-alert" },
        properties: { checkId: "lint", ruleId: "no-alert" },
      },
      {
        id: "types/2322",
        shortDescription: { text: "TypeScript: 2322" },
        properties: { checkId: "types", ruleId: "2322" },
      },
    ]);
    expect(run.results.map((result) => result.partialFingerprints)).toEqual([
      { "zedbee/v1": "finding-info" },
      { "zedbee/v1": "finding-warning" },
      { "zedbee/v1": "finding-error-2" },
      { "zedbee/v1": "finding-error" },
    ]);
    expect(run.results.map((result) => result.level)).toEqual([
      "warning",
      "warning",
      "error",
      "error",
    ]);

    const serializedError = run.results[3]!;
    expect(serializedError).toMatchObject({
      ruleId: "types/2322",
      ruleIndex: 2,
      level: "error",
      message: {
        text: "Type 'string' is not assignable to type 'number'.",
      },
      partialFingerprints: { "zedbee/v1": "finding-error" },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: "packages/app/src/file%20name.ts",
            },
            region: {
              startLine: 12,
              startColumn: 5,
              endLine: 14,
              endColumn: 9,
            },
          },
        },
      ],
      properties: {
        checkId: "types",
        ruleId: "2322",
        attributionKind: "range-overlap",
        staged: true,
        evidence: ["target line 12", "target line 14"],
        remediation: "Assign a number instead.",
        sourceExcerptTruncated: true,
        "zedbee/sourceExcerpt": {
          line: 12,
          text: "const answer: number = 'forty-two';",
          redacted: false,
          truncated: true,
        },
      },
    });
    expect(Object.hasOwn(serializedError, "fixes")).toBe(false);

    const serializedWarning = run.results[1]!;
    expect(
      Object.hasOwn(
        serializedWarning.locations[0].physicalLocation.region,
        "snippet",
      ),
    ).toBe(false);
    expect(JSON.stringify(serializedWarning)).not.toContain("sourceExcerpt");
    expect((run as any).invocations[0].executionSuccessful).toBe(true);
  });

  it("preserves the full committed source identity in invocation properties", () => {
    const report = createReport({
      mode: "base",
      baseline: "a".repeat(40),
      target: "b".repeat(40),
      requestedBase: "origin/main",
      changedFileCount: 3,
    });

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{ invocations: Array<Record<string, any>> }>;
    };

    expect(document.runs[0]!.invocations[0]!.properties).toMatchObject({
      mode: "base",
      baseline: "a".repeat(40),
      target: "b".repeat(40),
      requestedBase: "origin/main",
      changedFileCount: 3,
    });
  });

  it("rejects unsafe display text consistently with the JSON and text renderers", () => {
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 1,
        findings: [],
      },
      checks: [
        {
          checkId: "formatting",
          status: "incomplete",
          durationMs: 1,
          findings: [],
          error: {
            code: "PRETTIER_FAILED",
            message: "unsafe\u001b[2Jdiagnostic",
          },
        },
      ],
    });

    expect(() => renderSarif(report)).toThrow(/display text/i);
    expect(() => renderJson(report)).toThrow(/display text/i);
    expect(() => renderText(report, { width: 80, color: false })).toThrow(
      /display text/i,
    );
  });
});

it("does not advertise an index-only automatic fix for committed comparisons", () => {
  const finding = createFinding({
    automaticFix: {
      available: true,
      command: ["npx", "--no-install", "zedbee", "fix", "formatting"],
      scope: "working-file",
      writes: "working-tree",
      stagesChanges: false,
    },
  });
  const report = createReport({
    mode: "base",
    baseline: "a".repeat(40),
    target: "b".repeat(40),
    outcome: "blocked",
    exitCode: 1,
    checks: [
      {
        checkId: "formatting",
        status: "completed",
        durationMs: 0,
        findings: [finding],
      },
    ],
    summary: {
      passed: 0,
      warnings: 0,
      failed: 1,
      incomplete: 0,
      findings: [finding],
    },
  });
  expect(renderJson(report)).not.toContain('"automaticFix"');
  expect(renderSarif(report)).not.toContain("automaticFixCommand");
  for (const output of [
    renderJson(report),
    renderSarif(report),
    renderText(report, { color: false, width: 120 }),
  ]) {
    expect(output).toContain("same base range");
    expect(output).not.toContain("zedbee fix formatting");
  }
});
