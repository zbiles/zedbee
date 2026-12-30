import { expect, it } from "vitest";
import {
  analyzerDiagnostic,
  sanitizeAnalyzerDiagnostic,
} from "../../../../../src/core/checks/results/diagnostics.js";
import { sanitizeCheckResult } from "../../../../../src/core/checks/results/sanitize-result.js";
import { decodeWorkerResponse } from "../../../../../src/features/check-engine/data/runner/envelope.js";
import type { AnalyzerRequest } from "../../../../../src/features/check-engine/data/runner/protocol.js";

const failure = {
  type: "TypeError",
  ruleId: "@typescript-eslint/no-misused-promises",
  reason: "rule-execution-incompatible-types",
} as const;

it("preserves bounded lint failure details through the worker and public result boundaries", () => {
  const diagnostic = {
    ...analyzerDiagnostic({
      checkId: "lint",
      operation: "collect",
      category: "execution",
    }),
    snapshot: "target" as const,
    failure,
    stack: "/private/fixture-secret-marker",
  };
  const decoded = decodeWorkerResponse(
    { checkId: "lint", operation: "collect" } as AnalyzerRequest,
    {
      version: 1,
      ok: false,
      category: "execution",
      incomplete: {
        code: "TYPED_LINT_ANALYSIS_FAILED",
        message: "Typed lint failed in a managed rule.",
        remediation: "Reinstall Zedbee.",
        path: "src/second.ts",
        paths: ["src/second.ts"],
        diagnostic,
      },
    },
  );
  expect(decoded).toHaveProperty("error.diagnostic.failure", failure);
  expect(decoded).toHaveProperty("error.diagnostic.snapshot", "target");
  const result = sanitizeCheckResult({
    checkId: "lint",
    status: "incomplete",
    durationMs: 0,
    findings: [],
    error: {
      code: "TYPED_LINT_ANALYSIS_FAILED",
      message: "Typed lint failed in a managed rule.",
      diagnostic,
    },
  });
  expect(result.error?.diagnostic).toHaveProperty("failure", failure);
  expect(JSON.stringify({ decoded, result })).not.toContain(
    "fixture-secret-marker",
  );
});

it.each([
  { type: "fixture-secret-marker" },
  { ruleId: "project/fixture-secret-marker" },
  { reason: "fixture-secret-marker" },
])("rejects unrecognized lint failure metadata %j", (failure) => {
  expect(() =>
    sanitizeAnalyzerDiagnostic({
      ...analyzerDiagnostic({
        checkId: "lint",
        operation: "collect",
        category: "execution",
      }),
      failure,
    } as Parameters<typeof sanitizeAnalyzerDiagnostic>[0]),
  ).toThrow();
});

it("copies only allowlisted diagnostic fields through the public result boundary", () => {
  const diagnostic = {
    ...analyzerDiagnostic({
      checkId: "types",
      operation: "collect",
      category: "abnormal-exit",
      exitCode: 7,
      signal: "SIGABRT",
    }),
    stderr: "fixture-secret-marker",
    stack: "/private/fixture-secret-marker",
    environment: { TOKEN: "fixture-secret-marker" },
  };
  const result = sanitizeCheckResult({
    checkId: "types",
    status: "incomplete",
    durationMs: 0,
    findings: [],
    error: {
      code: "ANALYZER_FAILED",
      message: "The analyzer could not finish.",
      diagnostic,
    },
  });
  expect(result.error?.diagnostic).toEqual(
    analyzerDiagnostic({
      checkId: "types",
      operation: "collect",
      category: "abnormal-exit",
      exitCode: 7,
      signal: "SIGABRT",
    }),
  );
  expect(JSON.stringify(result)).not.toContain("fixture-secret-marker");
});

it.each(["category", "operation", "signal", "checkId"])(
  "rejects unrecognized %s values",
  (field) => {
    expect(() =>
      sanitizeAnalyzerDiagnostic({
        ...analyzerDiagnostic({
          checkId: "types",
          operation: "collect",
          category: "execution",
        }),
        [field]: "fixture-secret-marker",
      }),
    ).toThrow();
  },
);
