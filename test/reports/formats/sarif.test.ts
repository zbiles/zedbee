import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import type { CheckExecutionResult } from "../../../src/checks/contract/adapter.js";
import { convertTypescriptDiagnostic } from "../../../src/checks/typescript/convert-diagnostic.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import { ZEDBEE_VERSION } from "../../../src/shared/package-version.js";
import type {
  IncompleteDisposition,
  SourceExcerpt,
} from "../../../src/findings/types.js";
import { evaluatePolicy } from "../../../src/scan/policy.js";
import { renderJson } from "../../../src/reports/formats/json.js";
import { renderSarif } from "../../../src/reports/formats/sarif.js";
import { renderText } from "../../../src/reports/formats/text.js";
import { EMPTY_AGENT_GUIDANCE } from "../../../src/configuration/agent-guidance.js";
import { createFinding, createReport } from "../../helpers/scan-report.js";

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
  it("declares UTF-16 columns and preserves analyzer positions after a surrogate pair", () => {
    const source = ts.createSourceFile(
      "/snapshot/src/unicode.ts",
      'const face = "😀"; wrong;',
      ts.ScriptTarget.Latest,
    );
    const observation = convertTypescriptDiagnostic(
      {
        file: source,
        start: 19,
        length: 5,
        category: ts.DiagnosticCategory.Error,
        code: 2304,
        messageText: "Cannot find name 'wrong'.",
      },
      "/snapshot",
      "/repo",
    )!;
    const finding = createFinding(observation);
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
    );

    expect(document.runs[0].columnKind).toBe("utf16CodeUnits");
    expect(document.runs[0].results[0].locations[0].physicalLocation).toEqual({
      artifactLocation: { uri: "src/unicode.ts" },
      region: { startLine: 1, startColumn: 20, endLine: 1, endColumn: 25 },
    });
  });

  it.each<{
    name: string;
    check?: string;
    sourceExcerpt?: SourceExcerpt;
    expectedExcerpt?: SourceExcerpt;
  }>([
    {
      name: "an untruncated whole line",
      sourceExcerpt: {
        line: 4,
        text: "const value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "const value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a truncated line",
      sourceExcerpt: {
        line: 4,
        text: "const value = wrong;…",
        redacted: false,
        truncated: true,
      },
      expectedExcerpt: {
        line: 4,
        text: "const value = wrong;…",
        redacted: false,
        truncated: true,
      },
    },
    {
      name: "a display-sanitized tab",
      sourceExcerpt: {
        line: 4,
        text: "\tconst value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "  const value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a display-sanitized control",
      sourceExcerpt: {
        line: 4,
        text: "const\u0000value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "const�value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a redacted line",
      sourceExcerpt: { line: 4, redacted: true, truncated: false },
    },
    {
      name: "an excerpt on a secret finding",
      check: "secrets",
      sourceExcerpt: {
        line: 4,
        text: "const secret = hidden;",
        redacted: false,
        truncated: false,
      },
    },
    { name: "no source excerpt" },
  ])(
    "does not treat $name as source for a narrow region",
    ({ check, sourceExcerpt, expectedExcerpt }) => {
      const finding = createFinding({
        ...(check === undefined ? {} : { check }),
        location: {
          file: "src/value.ts",
          startLine: 4,
          startColumn: 15,
          endLine: 4,
          endColumn: 20,
        },
        ...(sourceExcerpt === undefined ? {} : { sourceExcerpt }),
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
      );
      const result = document.runs[0].results[0];

      expect(result.locations[0].physicalLocation).toEqual({
        artifactLocation: { uri: "src/value.ts" },
        region: { startLine: 4, startColumn: 15, endLine: 4, endColumn: 20 },
      });
      expect(result.properties.sourceExcerptTruncated).toBe(
        expectedExcerpt?.truncated,
      );
      expect(result.properties["zedbee/sourceExcerpt"]).toEqual(
        expectedExcerpt,
      );
      if (expectedExcerpt === undefined)
        expect(JSON.stringify(result)).not.toContain("sourceExcerpt");
    },
  );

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

  it.each([
    {
      name: "an infinite start line",
      location: {
        file: "src/infinite.ts",
        startLine: Number.POSITIVE_INFINITY,
        startColumn: 2,
        endLine: 5,
        endColumn: 4,
      },
      expectedRegion: undefined,
    },
    {
      name: "fractional and infinite optional coordinates",
      location: {
        file: "src/fractional.ts",
        startLine: 3,
        startColumn: 2.5,
        endLine: 4.25,
        endColumn: Number.POSITIVE_INFINITY,
      },
      expectedRegion: { startLine: 3 },
    },
    {
      name: "an end line before the start line",
      location: {
        file: "src/reversed-lines.ts",
        startLine: 8,
        startColumn: 4,
        endLine: 7,
        endColumn: 10,
      },
      expectedRegion: { startLine: 8, startColumn: 4 },
    },
    {
      name: "a reversed same-line column range",
      location: {
        file: "src/reversed-columns.ts",
        startLine: 10,
        startColumn: 8,
        endLine: 10,
        endColumn: 3,
      },
      expectedRegion: { startLine: 10, startColumn: 8, endLine: 10 },
    },
  ])(
    "omits invalid SARIF coordinates for $name",
    ({ location, expectedRegion }) => {
      const finding = createFinding({ location });
      const report = createReport({
        summary: {
          passed: 0,
          warnings: 0,
          failed: 1,
          incomplete: 0,
          findings: [finding],
        },
      });

      const document = JSON.parse(renderSarif(report)) as {
        runs: Array<{
          results: Array<{
            locations: Array<{
              physicalLocation: Record<string, unknown>;
            }>;
          }>;
        }>;
      };
      const physicalLocation =
        document.runs[0]!.results[0]!.locations[0]!.physicalLocation;

      if (expectedRegion === undefined) {
        expect(Object.hasOwn(physicalLocation, "region")).toBe(false);
      } else {
        expect(physicalLocation.region).toEqual(expectedRegion);
      }
    },
  );

  it("preserves multiline coordinates without claiming the first line is the entire region", () => {
    const finding = createFinding({
      location: {
        file: "src/multiline.ts",
        startLine: 12,
        startColumn: 9,
        endLine: 14,
        endColumn: 3,
      },
      sourceExcerpt: {
        line: 12,
        text: "const value = beginCall(",
        redacted: false,
        truncated: false,
      },
    });
    const report = createReport({
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{
        results: Array<{
          properties: Record<string, unknown>;
          locations: Array<{
            physicalLocation: Record<string, unknown>;
          }>;
        }>;
      }>;
    };

    expect(
      document.runs[0]!.results[0]!.locations[0]!.physicalLocation,
    ).toEqual({
      artifactLocation: { uri: "src/multiline.ts" },
      region: {
        startLine: 12,
        startColumn: 9,
        endLine: 14,
        endColumn: 3,
      },
    });
    expect(
      document.runs[0]!.results[0]!.properties["zedbee/sourceExcerpt"],
    ).toEqual({
      line: 12,
      text: "const value = beginCall(",
      redacted: false,
      truncated: false,
    });
  });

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
