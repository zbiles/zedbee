import { expect, it } from "vitest";
import ts from "typescript";
import { captureDiagnosticDetails } from "../../../../src/core/checks/results/diagnostic-capture.js";
import {
  retainDiagnosticDetails,
  applyDiagnosticDetails,
  withDiagnosticDetailSession,
} from "../../../../src/core/checks/results/diagnostic-session.js";
import { convertTypescriptDiagnostic } from "../../../../src/features/types/domain/convert-diagnostic.js";
import { fingerprintObservation } from "../../../../src/core/findings/attribution/fingerprint.js";

it("restores module and member names only in contextual final reports", async () => {
  await withDiagnosticDetailSession(async () => {
    const root = "/tmp/diagnostic-test";
    const source = ts.createSourceFile(
      root + "/value.ts",
      "import { Account } from './account';",
      ts.ScriptTarget.Latest,
    );
    const context = {
      snapshots: { targetDir: root },
      signal: new AbortController().signal,
    } as any;
    const set = await captureDiagnosticDetails(context, async () => ({
      checkId: "types",
      target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
      baselineObservations: [],
      targetObservations: [
        convertTypescriptDiagnostic(
          {
            category: ts.DiagnosticCategory.Error,
            code: 2305,
            messageText: "Module './account' has no exported member 'Account'.",
            file: source,
            start: 0,
            length: 1,
          },
          root,
          root,
        )!,
      ],
    }));
    expect(set.targetObservations[0]!.message).toContain("[source]");
    retainDiagnosticDetails(set);
    const finding = {
      ...set.targetObservations[0],
      id: fingerprintObservation(set.targetObservations[0]!),
      attribution: { kind: "range-overlap", staged: true, evidence: [] },
    };
    const report = {
      checks: [{ findings: [finding] }],
      summary: { findings: [finding] },
    } as any;
    const contextual = applyDiagnosticDetails(report, "contextual");
    expect(contextual.summary.findings[0].message).toBe(
      "Module './account' has no exported member 'Account'.",
    );
    expect(
      applyDiagnosticDetails(report, "source-free").summary.findings[0].message,
    ).toContain("[source]");
    expect(contextual.summary.findings[0].id).toBe(finding.id);
  });
});

it("does not reuse details across scan sessions", async () => {
  await withDiagnosticDetailSession(async () => {
    const finding = {
      id: "a".repeat(64),
      check: "types",
      rule: "typescript/TS2304",
      message: "Cannot find name '[source]'.",
      severity: "error",
      attribution: { kind: "none", staged: false, evidence: [] },
    } as any;
    const report = {
      checks: [{ findings: [finding] }],
      summary: { findings: [finding] },
    } as any;
    expect(
      applyDiagnosticDetails(report, "contextual").summary.findings[0].message,
    ).not.toContain("Account");
  });
});

it("retains warm-cache eligibility for clean results and messages without names", async () => {
  const { needsContextualDiagnosticDetails } =
    await import("../../../../src/core/checks/results/diagnostic-session.js");
  const set = {
    checkId: "types",
    target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
    baselineObservations: [],
    targetObservations: [],
  };
  expect(needsContextualDiagnosticDetails(set)).toBe(false);
  const observation = {
    check: "types",
    rule: "typescript/TS2532",
    identity: "type",
    severity: "error" as const,
    message: "Object is possibly 'undefined'.",
  };
  expect(
    needsContextualDiagnosticDetails({
      ...set,
      targetObservations: [observation],
    }),
  ).toBe(false);
  expect(
    needsContextualDiagnosticDetails({
      ...set,
      targetObservations: [
        {
          ...observation,
          rule: "typescript/TS2322",
          message: "Type '[source]' is not assignable to type '[source]'.",
        },
      ],
    }),
  ).toBe(true);
});

it("rejects malformed and unbounded private detail envelopes", async () => {
  const { sanitizeDiagnosticDetails } =
    await import("../../../../src/core/checks/contract/diagnostic-details.js");
  expect(() =>
    sanitizeDiagnosticDetails(Array.from({ length: 257 }, () => ({}))),
  ).toThrow();
  expect(() =>
    sanitizeDiagnosticDetails([{ findingId: "x", message: "safe" }]),
  ).toThrow();
  expect(() =>
    sanitizeDiagnosticDetails([
      { findingId: "a".repeat(64), message: "unsafe\u001b[31m" },
    ]),
  ).toThrow();
});

it.each([
  [
    "typescript/TS2591",
    "Cannot find name 'process'. Do you need to install type definitions for node? Try `npm i --save-dev @types/node` and then add 'node' to the types field in your tsconfig.",
  ],
  [
    "react/no-unescaped-entities",
    '`"` can be escaped with `&quot;`, `&ldquo;`, `&#34;`, `&rdquo;`.',
  ],
  [
    "react/no-unescaped-entities",
    "`'` can be escaped with `&apos;`, `&lsquo;`, `&#39;`, `&rsquo;`.",
  ],
] as const)(
  "restores reviewed %s vocabulary and requests fresh context on cache hits",
  async (rule, original) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const { needsContextualDiagnosticDetails } =
      await import("../../../../src/core/checks/results/diagnostic-session.js");
    const root = "/tmp/diagnostic-test";
    const observation = {
      check: rule.startsWith("typescript/") ? "types" : "reactCorrectness",
      rule,
      identity: rule,
      severity: "error" as const,
      message: "Problem with [source].",
      location: { file: "value.tsx", startLine: 1 },
    };
    const set = await captureDiagnosticDetails(
      {
        snapshots: { targetDir: root },
        signal: new AbortController().signal,
      } as any,
      async () => {
        recordDiagnosticDetail(
          observation,
          original,
          root,
          'export const View = () => <div>"process"</div>;',
        );
        return {
          checkId: observation.check,
          target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
          baselineObservations: [],
          targetObservations: [observation],
        };
      },
    );
    expect(set.diagnosticDetails?.[0]?.message).toBe(original);
    expect(set.diagnosticDetails?.[0]?.redaction).toBeUndefined();
    expect(needsContextualDiagnosticDetails(set)).toBe(true);
  },
);

it("keeps a 4096-character cut valid when it lands on a space", async () => {
  await withDiagnosticDetailSession(async () => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const root = "/tmp/diagnostic-test";
    const prefix = "Cannot find name '";
    const original = `${prefix}${"a".repeat(4095 - prefix.length)} b'.`;
    const observation = {
      check: "types",
      rule: "typescript/TS2304",
      identity: "name",
      severity: "error" as const,
      message: "Cannot find name '[source]'.",
      location: { file: "value.ts", startLine: 1 },
    };
    const context = {
      snapshots: { targetDir: root },
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof captureDiagnosticDetails>[0];
    const set = await captureDiagnosticDetails(context, () => {
      recordDiagnosticDetail(observation, original, root, "export {};");
      return Promise.resolve({
        checkId: "types" as const,
        target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
        baselineObservations: [],
        targetObservations: [observation],
      });
    });
    const message = set.diagnosticDetails?.[0]?.message ?? "";
    expect(message.length).toBeGreaterThan(4000);
    expect(message.endsWith(" ")).toBe(false);
    expect(() => retainDiagnosticDetails(set)).not.toThrow();
  });
});

it("retains a useful source-free fallback when an unsupported diagnostic is reused", async () => {
  const { retainDiagnosticDetails } =
    await import("../../../../src/core/checks/results/diagnostic-session.js");
  const { fingerprintObservation } =
    await import("../../../../src/core/findings/attribution/fingerprint.js");
  const observation = {
    check: "reactCorrectness",
    rule: "react-hooks/set-state-in-effect",
    identity: "effect",
    severity: "error" as const,
    message: "The analyzer reported a diagnostic.",
  };
  const finding = {
    ...observation,
    id: fingerprintObservation(observation),
    attribution: { kind: "none", staged: false, evidence: [] },
  } as any;
  await withDiagnosticDetailSession(async () => {
    retainDiagnosticDetails({
      checkId: observation.check,
      target: { id: ".", kind: "workspace", relativeRoot: "." },
      baselineObservations: [],
      targetObservations: [observation],
    });
    const report = {
      checks: [{ findings: [finding] }],
      summary: { findings: [finding] },
    } as any;
    expect(
      applyDiagnosticDetails(report, "contextual").summary.findings[0].message,
    ).toBe(
      "Calling setState synchronously within an effect can trigger cascading renders.",
    );
  });
});

it.each([
  ["displayName", "export const displayName = 1;", false],
  [
    "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6uX9z",
    'const AWS_SECRET_ACCESS_KEY = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6uX9z";',
    true,
  ],
])(
  "reviews prop validation names without exposing secrets",
  async (name, source, redacted) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const root = "/tmp/diagnostic-test";
    const observation = {
      check: "reactCorrectness",
      rule: "react/prop-types",
      identity: "props",
      severity: "error" as const,
      message: "'[source]' is missing in props validation",
      location: { file: "value.jsx", startLine: 1 },
    };
    const set = await captureDiagnosticDetails(
      {
        snapshots: { targetDir: root },
        signal: new AbortController().signal,
      } as any,
      async () => {
        recordDiagnosticDetail(
          observation,
          `'${name}' is missing in props validation`,
          root,
          source,
        );
        return {
          checkId: observation.check,
          target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
          baselineObservations: [],
          targetObservations: [observation],
        };
      },
    );
    const detail = set.diagnosticDetails?.[0];
    expect(detail?.message.includes(name)).toBe(!redacted);
    expect(detail?.redaction?.redacted === true).toBe(redacted);
  },
);

it("only skips contextual reruns when every supported target is explicitly paired", async () => {
  const { needsContextualDiagnosticDetails } =
    await import("../../../../src/core/checks/results/diagnostic-session.js");
  const item = {
    check: "types",
    rule: "typescript/TS2305",
    identity: "one",
    comparisonIdentity: "same",
    severity: "error" as const,
    message: "Module '[source]' has no exported member '[source]'.",
  };
  const set = {
    checkId: "types",
    target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
    baselineObservations: [item],
    targetObservations: [item],
  };
  expect(needsContextualDiagnosticDetails(set)).toBe(false);
  expect(needsContextualDiagnosticDetails(set, false)).toBe(true);
  expect(
    needsContextualDiagnosticDetails({
      ...set,
      targetObservations: [item, item],
    }),
  ).toBe(true);
  expect(
    needsContextualDiagnosticDetails({ ...set, baselineObservations: [] }),
  ).toBe(true);
  const { comparisonIdentity: _identity, ...unpaired } = item;
  expect(
    needsContextualDiagnosticDetails({
      ...set,
      targetObservations: [unpaired],
    }),
  ).toBe(true);
  expect(
    needsContextualDiagnosticDetails({ ...set, checkId: "reactCorrectness" }),
  ).toBe(true);
});
