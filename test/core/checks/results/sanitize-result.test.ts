import { describe, expect, it } from "vitest";
import {
  PUBLIC_ATTRIBUTION_FIELDS,
  PUBLIC_CHECK_ERROR_FIELDS,
  PUBLIC_CHECK_RESULT_FIELDS,
  PUBLIC_FINDING_FIELDS,
  PUBLIC_LOCATION_FIELDS,
  PUBLIC_SOURCE_EXCERPT_FIELDS,
} from "./public-result-fields.js";
import { sanitizeCheckResult } from "../../../../src/core/checks/results/sanitize-result.js";
import {
  PUBLIC_CHECK_TARGET_FIELDS,
  sanitizeCheckTarget,
} from "../../../../src/core/catalog/check-target.js";
import type { CheckResult } from "../../../../src/core/findings/types.js";

describe("public result sanitizer contract", () => {
  it("requires an intentional sanitizer update for every new public field", () => {
    // Each production registry also `satisfies Record<keyof Contract, true>`,
    // so adding a contract field without updating the sanitizer fails typecheck.
    expect(Object.keys(PUBLIC_CHECK_RESULT_FIELDS)).toEqual([
      "coverageEvidence",
      "scopeReason",
      "comparisonContext",
      "eslintAnalysis",
      "checkId",
      "target",
      "status",
      "durationMs",
      "findings",
      "error",
      "skipReason",
      "incompleteDisposition",
      "formattingProvenance",
      "formattingCoverage",
    ]);
    expect(Object.keys(PUBLIC_FINDING_FIELDS)).toEqual([
      "messageRedaction",
      "id",
      "check",
      "rule",
      "severity",
      "message",
      "location",
      "remediation",
      "automaticFix",
      "sourceExcerpt",
      "attribution",
    ]);
    expect(Object.keys(PUBLIC_LOCATION_FIELDS)).toEqual([
      "file",
      "startLine",
      "startColumn",
      "endLine",
      "endColumn",
    ]);
    expect(Object.keys(PUBLIC_ATTRIBUTION_FIELDS)).toEqual([
      "kind",
      "staged",
      "evidence",
    ]);
    expect(Object.keys(PUBLIC_SOURCE_EXCERPT_FIELDS)).toEqual([
      "line",
      "text",
      "redacted",
      "truncated",
    ]);
    expect(Object.keys(PUBLIC_CHECK_ERROR_FIELDS)).toEqual([
      "diagnostic",
      "code",
      "message",
      "path",
      "paths",
      "snapshot",
      "comparisonParent",
      "projectPaths",
      "parseFailures",
      "temporaryPath",
      "remediation",
    ]);
    expect(Object.keys(PUBLIC_CHECK_TARGET_FIELDS)).toEqual([
      "id",
      "kind",
      "relativeRoot",
    ]);
  });

  it("copies bounded coverage evidence while omitting unsafe paths and extra fields", () => {
    const result = sanitizeCheckResult({
      checkId: "lint",
      status: "completed",
      durationMs: 0,
      findings: [],
      coverageEvidence: {
        kind: "selected",
        paths: [
          "src/a.ts",
          "../private",
          "a\\b",
          ...Array.from({ length: 10 }, (_, i) => `src/${i}.ts`),
        ],
        total: 13,
        extra: "private",
      },
    } as CheckResult);
    expect(result.coverageEvidence).toEqual({
      kind: "selected",
      paths: [
        "src/a.ts",
        ...Array.from({ length: 7 }, (_, i) => `src/${i}.ts`),
      ],
      total: 13,
    });
    expect(Object.isFrozen(result.coverageEvidence?.paths)).toBe(true);
  });

  it("preserves actionable safe error fields", () => {
    const result = sanitizeCheckResult({
      checkId: "formatting",
      status: "incomplete",
      durationMs: 1,
      findings: [],
      error: {
        code: "PRETTIER_FAILED",
        message: "Prettier could not analyze the staged file.",
        path: "src/value.ts",
        remediation: "Fix the parser error and stage the result.",
      },
    } as CheckResult);

    expect(result.error).toEqual({
      code: "PRETTIER_FAILED",
      message: "Prettier could not analyze the staged file.",
      path: "src/value.ts",
      remediation: "Fix the parser error and stage the result.",
    });
  });

  it.each(["block", "warn"] as const)(
    "preserves the exact incomplete disposition %s",
    (incompleteDisposition) => {
      const result = sanitizeCheckResult({
        checkId: "vulnerabilities",
        status: "incomplete",
        durationMs: 1,
        findings: [],
        incompleteDisposition,
        error: {
          code: "OSV_UNAVAILABLE",
          message: "OSV is unavailable.",
          remediation: "Retry when connectivity is restored.",
        },
      } as CheckResult);

      expect(result.incompleteDisposition).toBe(incompleteDisposition);
      expect(result.status).toBe("incomplete");
    },
  );

  it("rejects incomplete disposition on a completed result", () => {
    expect(() =>
      sanitizeCheckResult({
        checkId: "vulnerabilities",
        status: "completed",
        durationMs: 1,
        findings: [],
        incompleteDisposition: "warn",
      } as CheckResult),
    ).toThrow(/incomplete disposition/i);
  });

  it.each(["/repo/src/value.ts", "../outside.ts", "src/unsafe\u001b.ts"])(
    "rejects an unsafe repository error path %j",
    (path) => {
      expect(() =>
        sanitizeCheckResult({
          checkId: "formatting",
          status: "incomplete",
          durationMs: 1,
          findings: [],
          error: {
            code: "PRETTIER_FAILED",
            message: "Prettier failed.",
            path,
          },
        } as CheckResult),
      ).toThrow(/repository-relative path/i);
    },
  );

  it("rejects an adapter-supplied temporary path", () => {
    expect(() =>
      sanitizeCheckResult({
        checkId: "formatting",
        status: "incomplete",
        durationMs: 1,
        findings: [],
        error: {
          code: "PRETTIER_FAILED",
          message: "Prettier failed.",
          temporaryPath: "/tmp/adapter-controlled",
        },
      } as CheckResult),
    ).toThrow(/temporary path/i);
  });

  it.each([
    { id: "web", kind: "repository.verbose", relativeRoot: "." },
    { id: "web", kind: "workspace", relativeRoot: "apps/\u202eweb" },
    { id: "web", kind: "workspace", relativeRoot: `apps/${"x".repeat(256)}` },
    {
      id: "web",
      kind: "workspace",
      relativeRoot: `apps/${"x".repeat(4096)}`,
    },
  ])("rejects an invalid or unsafe target %#", (target) => {
    expect(() =>
      sanitizeCheckTarget(
        target as unknown as import("../../../../src/core/catalog/check-target.js").CheckTarget,
      ),
    ).toThrow(/target|repository-relative path/i);
  });
});

it("derives parse failure reasons from trusted parser codes", () => {
  const result = sanitizeCheckResult({
    checkId: "structuralSecurity",
    status: "incomplete",
    durationMs: 0,
    findings: [],
    error: {
      code: "STRUCTURAL_SECURITY_PARSE_FAILED",
      message: "Could not parse selected files.",
      parseFailures: {
        omitted: 0,
        files: [
          {
            path: "a.ts",
            snapshot: "staged",
            line: 1,
            column: 7,
            typescriptCode: 1109,
            reason: "/private/tmp/snapshot/token = fixture",
          },
          {
            path: "closing.ts",
            snapshot: "staged",
            line: 2,
            column: 1,
            typescriptCode: 1005,
            expectedToken: "}",
            reason: "replace me",
          },
          {
            path: "invalid-token.ts",
            snapshot: "staged",
            line: 2,
            column: 1,
            typescriptCode: 1005,
            expectedToken: "/private/tmp/snapshot",
            reason: "replace me",
          },
          {
            path: "b.ts",
            snapshot: "baseline",
            line: 1,
            column: 7,
            reason: "at parse (/private/tmp/snapshot/b.ts:1:7)",
          },
        ],
      },
    },
  });
  expect(
    result.error?.parseFailures?.files.map(({ reason }) => reason),
  ).toEqual([
    "Expression expected.",
    "'}' expected.",
    "TypeScript expected another token.",
    "The structural parser could not recognize this syntax.",
  ]);
});
