import { expect, it } from "vitest";
import { captureDiagnosticDetails } from "../../../../src/core/checks/results/diagnostic-capture.js";

it.each([
  [
    "@typescript-eslint/require-await",
    "Async arrow function has no 'await' expression.",
    "export const f=async()=>1;",
    false,
  ],
  [
    "typescript/TS2875",
    "This JSX tag requires the module path 'react/jsx-runtime' to exist, but none could be found. Make sure you have types for the appropriate package installed.",
    "export const f=<div/>;",
    false,
  ],
  [
    "typescript/TS2305",
    "Module 'https://user:password@host/path' has no exported member 'Account'.",
    "export const x=1;",
    true,
  ],
  [
    "typescript/TS2305",
    "Module '\"/Users/someone/project/src/account\"' has no exported member 'Account'.",
    "export const x=1;",
    true,
  ],
  [
    "typescript/TS2304",
    "Cannot find name 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6uX9z'.",
    'const AWS_SECRET_ACCESS_KEY = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6uX9z";',
    true,
  ],
] as const)(
  "reviews %s prose using captured context",
  async (rule, original, content, redacted) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const root = "/tmp/diagnostic-test";
    const observation = {
      check: rule.startsWith("typescript/") ? "types" : "lint",
      rule,
      identity: rule,
      severity: "error" as const,
      message: "Problem with [source].",
      location: { file: "value.ts", startLine: 1, startColumn: 1 },
    };
    const set = await captureDiagnosticDetails(
      {
        snapshots: { targetDir: root },
        signal: new AbortController().signal,
      } as any,
      async () => {
        recordDiagnosticDetail(observation, original, root, content);
        return {
          checkId: observation.check,
          target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
          baselineObservations: [],
          targetObservations: [observation],
        };
      },
    );
    expect(set.diagnosticDetails?.[0]?.redaction?.redacted === true).toBe(
      redacted,
    );
    if (!redacted) expect(set.diagnosticDetails?.[0]?.message).toBe(original);
    else expect(set.diagnosticDetails?.[0]?.message).not.toBe(original);
    if (original.includes("https://"))
      expect(set.diagnosticDetails?.[0]?.message).toContain("Account");
    if (original.includes("/Users/"))
      expect(set.diagnosticDetails?.[0]?.message).not.toContain("/Users/");
  },
);

it.each([
  '`"` can be escaped with `private-token`.',
  "`private-source` can be escaped with `&quot;`.",
  '`"` can be escaped with `&quot;`\u001b[31m.',
])(
  "withholds custom React entity options and control characters: %s",
  async (original) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const root = "/tmp/diagnostic-test";
    const observation = {
      check: "reactCorrectness",
      rule: "react/no-unescaped-entities",
      identity: "entity",
      severity: "error" as const,
      message: "Problem with [source].",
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
          "const password = 'private-token';",
        );
        return {
          checkId: observation.check,
          target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
          baselineObservations: [],
          targetObservations: [observation],
        };
      },
    );
    expect(set.diagnosticDetails?.[0]?.message).not.toContain("private-");
    expect(set.diagnosticDetails?.[0]?.message).not.toContain("\u001b");
    expect(set.diagnosticDetails?.[0]?.redaction?.redacted).toBe(true);
  },
);

it.each([
  ["process", "export const x = process.pid;", false],
  ["PrivateToken", "const api_key = 'PrivateToken';", true],
  [
    "aB3dlongerplainvalue",
    'const password = "aB3d";\nconst token = "aB3dlongerplainvalue";',
    true,
  ],
  ["/private/absolute", "export {};", true],
  ["process\u001b[31m", "export {};", true],
] as const)(
  "reviews TS2591 identifiers without bypassing sensitive context: %s",
  async (name, source, redacted) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const root = "/tmp/diagnostic-test";
    const original = `Cannot find name '${name}'. Do you need to install type definitions for node? Try \`npm i --save-dev @types/node\` and then add 'node' to the types field in your tsconfig.`;
    const observation = {
      check: "types",
      rule: "typescript/TS2591",
      identity: "name",
      severity: "error" as const,
      message: "Cannot find name '[source]'.",
    };
    const collect = async () => {
      recordDiagnosticDetail(observation, original, root, source);
      return {
        checkId: "types",
        target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
        baselineObservations: [],
        targetObservations: [observation],
      };
    };
    const context = {
      snapshots: { targetDir: root },
      signal: new AbortController().signal,
    } as any;
    const result = await captureDiagnosticDetails(context, collect);
    expect(result.diagnosticDetails?.[0]?.redaction?.redacted === true).toBe(
      redacted,
    );
    if (redacted) {
      expect(result.diagnosticDetails?.[0]?.message).not.toContain(name);
      expect(result.diagnosticDetails?.[0]?.message).not.toContain(
        name.slice(4),
      );
    }
    const sourceFree = await captureDiagnosticDetails(
      {
        ...context,
        config: { reporting: { messages: "source-free" } },
      },
      collect,
    );
    expect(sourceFree.diagnosticDetails).toBeUndefined();
    expect(sourceFree.targetObservations[0]?.message).toContain("[source]");
  },
);

it.each([
  [
    "reactCorrectness",
    "react/prop-types",
    "A component prop is missing validation.",
  ],
  [
    "reactCorrectness",
    "react-hooks/set-state-in-effect",
    "Calling setState synchronously within an effect can trigger cascading renders.",
  ],
  [
    "reactAccessibility",
    "jsx-a11y/no-autofocus",
    "The autoFocus prop should not be used, as it can reduce usability and accessibility for users.",
  ],
  [
    "lint",
    "@typescript-eslint/no-redundant-type-constituents",
    "A type constituent is redundant in a union or intersection.",
  ],
])("explains withheld %s %s diagnostics", async (check, rule, message) => {
  const { recordDiagnosticDetail } =
    await import("../../../../src/core/checks/results/diagnostic-capture.js");
  const root = "/tmp/diagnostic-test";
  const observation = {
    check,
    rule,
    identity: rule,
    severity: "error" as const,
    message: "Problem with [source].",
    location: { file: "value.ts", startLine: 1 },
  };
  const set = await captureDiagnosticDetails(
    {
      snapshots: { targetDir: root },
      signal: new AbortController().signal,
    } as any,
    async () => {
      recordDiagnosticDetail(
        observation,
        "Unreviewed analyzer output",
        root,
        "export {};",
      );
      return {
        checkId: check,
        target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
        baselineObservations: [],
        targetObservations: [observation],
      };
    },
  );
  expect(set.diagnosticDetails?.[0]?.message).toBe(message);
  expect(set.diagnosticDetails?.[0]?.redaction?.redacted).toBe(true);
});

it("retains a reviewed primitive while withholding a redundant union literal", async () => {
  const { recordDiagnosticDetail } =
    await import("../../../../src/core/checks/results/diagnostic-capture.js");
  const root = "/tmp/diagnostic-test";
  const observation = {
    check: "lint",
    rule: "@typescript-eslint/no-redundant-type-constituents",
    identity: "union",
    severity: "error" as const,
    message: "[source] is overridden by [source] in this union type.",
    location: { file: "value.ts", startLine: 1 },
  };
  const set = await captureDiagnosticDetails(
    {
      snapshots: { targetDir: root },
      signal: new AbortController().signal,
    } as any,
    async () => {
      recordDiagnosticDetail(
        observation,
        '"sensitive" is overridden by string in this union type.',
        root,
        'type T = "sensitive" | string;',
      );
      return {
        checkId: observation.check,
        target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
        baselineObservations: [],
        targetObservations: [observation],
      };
    },
  );
  expect(set.diagnosticDetails?.[0]?.message).toBe(
    "A union constituent is overridden by string.",
  );
  expect(set.diagnosticDetails?.[0]?.redaction?.redacted).toBe(true);
  const { needsContextualDiagnosticDetails } =
    await import("../../../../src/core/checks/results/diagnostic-session.js");
  expect(needsContextualDiagnosticDetails(set)).toBe(true);
});

it.each([
  [
    "@typescript-eslint/no-unsafe-return",
    "Unsafe return of a value of type `any`.",
    "export const f = (x: any) => x;",
    "Unsafe return of a value of type `any`.",
  ],
  [
    "@typescript-eslint/no-unsafe-member-access",
    "Unsafe member access .account on an `any` value.",
    "export const f = (x: any) => x.account;",
    "Unsafe member access .account on an `any` value.",
  ],
  [
    "@typescript-eslint/no-unsafe-member-access",
    "Unsafe member access ['private-literal'] on an `any` value.",
    "export const f = (x: any) => x['private-literal'];",
    "Problem with [redacted detail].",
  ],
  [
    "@typescript-eslint/no-unsafe-member-access",
    "Unsafe member access .PrivateToken on an `any` value.",
    "const api_key = 'PrivateToken';",
    "Unsafe member access .[redacted value] on an `any` value.",
  ],
  [
    "@typescript-eslint/no-unsafe-member-access",
    "Unsafe member access .account\u001b[31m on an `any` value.",
    "export {};",
    "Problem with [redacted detail].",
  ],
  [
    "@typescript-eslint/no-unsafe-return",
    "Unsafe return of type `Box<'private-literal'>` from function with return type `Box<string>`.",
    "export {};",
    "Problem with [redacted detail].",
  ],
] as const)(
  "reviews unsafe lint detail without exposing literals: %s",
  async (rule, original, source, expected) => {
    const { recordDiagnosticDetail } =
      await import("../../../../src/core/checks/results/diagnostic-capture.js");
    const { needsContextualDiagnosticDetails } =
      await import("../../../../src/core/checks/results/diagnostic-session.js");
    const root = "/tmp/diagnostic-test";
    const observation = {
      check: "lint",
      rule,
      identity: rule,
      severity: "error" as const,
      message: "Problem with [source].",
      location: { file: "value.ts", startLine: 1 },
    };
    const set = await captureDiagnosticDetails(
      {
        snapshots: { targetDir: root },
        signal: new AbortController().signal,
      } as any,
      async () => {
        recordDiagnosticDetail(observation, original, root, source);
        return {
          checkId: "lint",
          target: { id: ".", kind: "workspace" as const, relativeRoot: "." },
          baselineObservations: [],
          targetObservations: [observation],
        };
      },
    );
    expect(set.diagnosticDetails?.[0]?.message).toBe(expected);
    expect(needsContextualDiagnosticDetails(set)).toBe(true);
  },
);
