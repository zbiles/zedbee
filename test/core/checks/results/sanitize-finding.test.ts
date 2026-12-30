import { describe, expect, it } from "vitest";
import { sanitizeCheckResult } from "../../../../src/core/checks/results/sanitize-result.js";
import type { CheckResult } from "../../../../src/core/findings/types.js";

const lintAutomaticFix = {
  available: true,
  command: ["npx", "--no-install", "zedbee", "fix", "lint"],
  scope: "finding",
  writes: "working-tree",
  stagesChanges: false,
} as const;

describe("public result sanitizer contract", () => {
  it("copies only supported source-free automatic fix guidance", () => {
    const result = sanitizeCheckResult({
      checkId: "lint",
      status: "completed",
      durationMs: 0,
      findings: [
        {
          id: "finding",
          check: "lint",
          rule: "rule",
          severity: "error",
          message: "message",
          automaticFix: lintAutomaticFix,
          attribution: { kind: "none", staged: false, evidence: [] },
        },
      ],
    } as CheckResult);

    expect(result.findings[0]?.automaticFix).toEqual(lintAutomaticFix);
    expect(Object.isFrozen(result.findings[0]?.automaticFix?.command)).toBe(
      true,
    );
  });

  it.each([
    [
      "malformed command",
      { ...lintAutomaticFix, command: ["zedbee fix lint"] },
    ],
    [
      "control character command",
      {
        ...lintAutomaticFix,
        command: ["npx", "--no-install", "zedbee", "fix", "lint\n"],
      },
    ],
    ["unsupported availability", { ...lintAutomaticFix, available: false }],
    ["staging behavior", { ...lintAutomaticFix, stagesChanges: true }],
    ["extra payload", { ...lintAutomaticFix, replacement: "const secret = 1" }],
  ])("rejects %s automatic fix metadata", (_label, automaticFix) => {
    expect(() =>
      sanitizeCheckResult({
        checkId: "lint",
        status: "completed",
        durationMs: 0,
        findings: [
          {
            id: "finding",
            check: "lint",
            rule: "rule",
            severity: "error",
            message: "message",
            automaticFix,
            attribution: { kind: "none", staged: false, evidence: [] },
          },
        ],
      } as CheckResult),
    ).toThrow(/automatic fix|supported/i);
  });

  it("sanitizes a source excerpt without collapsing code indentation", () => {
    const result = sanitizeCheckResult({
      checkId: "formatting",
      status: "completed",
      durationMs: 1,
      findings: [
        {
          id: "formatting:src/value.ts:2",
          check: "formatting",
          rule: "prettier",
          severity: "error",
          message: "Formatting differs.",
          location: { file: "src/value.ts", startLine: 2, endLine: 2 },
          sourceExcerpt: {
            line: 2,
            text: "  const BIDI_MARKER = 'before\u202eafter';\u001b[31m",
            redacted: false,
            truncated: false,
          },
          attribution: {
            kind: "transformation-diff",
            staged: true,
            evidence: [],
          },
        },
      ],
    } as CheckResult);

    expect(result.findings[0]?.sourceExcerpt).toEqual({
      line: 2,
      text: "  const BIDI_MARKER = 'before�after';�[31m",
      redacted: false,
      truncated: false,
    });
  });

  it("redacts source text based on the secrets finding identity", () => {
    const result = sanitizeCheckResult({
      checkId: "secrets",
      status: "completed",
      durationMs: 1,
      findings: [
        {
          id: "secrets:src/value.ts:2",
          check: "secrets",
          rule: "generic-api-key",
          severity: "error",
          message: "A staged secret was detected.",
          location: { file: "src/value.ts", startLine: 2, endLine: 2 },
          sourceExcerpt: {
            line: 2,
            text: "SECRET-MUST-NOT-LEAK",
            redacted: false,
            truncated: true,
          },
          attribution: {
            kind: "range-overlap",
            staged: true,
            evidence: [],
          },
        },
      ],
    });

    expect(result.findings[0]?.sourceExcerpt).toEqual({
      line: 2,
      redacted: true,
      truncated: false,
    });
    expect(JSON.stringify(result)).not.toContain("SECRET-MUST-NOT-LEAK");
  });

  it.each([
    ["mismatched line", { line: 3, text: "const value = 1;" }],
    ["oversized text", { line: 2, text: "x".repeat(501) }],
  ])("rejects a source excerpt with %s", (_label, excerpt) => {
    expect(() =>
      sanitizeCheckResult({
        checkId: "formatting",
        status: "completed",
        durationMs: 1,
        findings: [
          {
            id: "formatting:src/value.ts:2",
            check: "formatting",
            rule: "prettier",
            severity: "error",
            message: "Formatting differs.",
            location: { file: "src/value.ts", startLine: 2, endLine: 2 },
            sourceExcerpt: {
              ...excerpt,
              redacted: false,
              truncated: false,
            },
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: [],
            },
          },
        ],
      } as CheckResult),
    ).toThrow(/source excerpt/i);
  });

  it.each([
    ["ANSI", "unsafe\u001b[31mtext"],
    ["CRLF", "unsafe\r\ntext"],
    ["bidi", "unsafe\u202etext"],
    ["oversized", "x".repeat(4097)],
  ])("rejects %s display text", (_label, message) => {
    expect(() =>
      sanitizeCheckResult({
        checkId: "lint",
        status: "incomplete",
        durationMs: 0,
        findings: [],
        error: { code: "FAILED", message },
      }),
    ).toThrow(/display text/i);
  });

  it.each<
    [
      string,
      {
        status?: string;
        finding?: { severity?: string; kind?: string; staged?: string };
      },
    ]
  >([
    ["status", { status: "completed.toUpperCase()" }],
    ["severity", { finding: { severity: "error.toUpperCase()" } }],
    ["attribution kind", { finding: { kind: "range-overlap.verbose" } }],
    ["attribution staged", { finding: { staged: "true" } }],
  ])(
    "rejects an invalid runtime %s enum before rendering",
    (_label, mutation) => {
      const finding = {
        id: "finding",
        check: "lint",
        rule: "rule",
        severity: mutation.finding?.severity ?? "error",
        message: "message",
        attribution: {
          kind: mutation.finding?.kind ?? "syntax-ownership",
          staged: mutation.finding?.staged ?? true,
          evidence: [],
        },
      };
      const result = {
        checkId: "lint",
        status: mutation.status ?? "completed",
        durationMs: 0,
        findings: [finding],
      } as unknown as CheckResult;

      expect(() => sanitizeCheckResult(result)).toThrow(/invalid|expected/i);
    },
  );

  it.each([
    "range-overlap",
    "syntax-ownership",
    "transformation-diff",
    "baseline-comparison",
    "metric-delta",
    "none",
  ] as const)("accepts the exact supported attribution kind %s", (kind) => {
    expect(
      sanitizeCheckResult({
        checkId: "lint",
        status: "completed",
        durationMs: 0,
        findings: [
          {
            id: "finding",
            check: "lint",
            rule: "rule",
            severity: "error",
            message: "message",
            attribution: { kind, staged: true, evidence: [] },
          },
        ],
      }).findings[0]?.attribution.kind,
    ).toBe(kind);
  });
});
