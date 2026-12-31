import {
  cleanEslintResults,
  failingEslintResults,
} from "../../../helpers/eslint-results.js";
import { describe, expect, it } from "vitest";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { createReactAdapter } from "../../../../src/features/react/domain/adapter.js";
import { reactCorrectnessAdapter } from "../../../../src/features/react/domain/correctness-adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { reactContext } from "./correctness-adapter-fixture.js";

describe("reactCorrectnessAdapter", () => {
  it("attributes only the new changed-line finding and ignores clean live code", async () => {
    const { fixtures, changedFiles, run } = await reactContext("react");
    const existing = [
      "export function Existing({ ready }: { ready: boolean }) {",
      "  if (ready) React.useState(0);",
      "  return null;",
      "}",
      "",
    ].join("\n");
    await fixtures.baseline.write("src/app.tsx", existing);
    await fixtures.staged.write(
      "src/app.tsx",
      [
        existing.trimEnd(),
        "export function Added({ ready }: { ready: boolean }) {",
        "  if (ready) React.useState(0);",
        "  return null;",
        "}",
        "",
      ].join("\n"),
    );
    await fixtures.live.write(
      "src/app.tsx",
      "export function Added() { return null; }\n",
    );
    changedFiles.set("src/app.tsx", {
      path: "src/app.tsx",
      status: "modified",
      addedRanges: [{ start: 5, end: 8 }],
    });

    const collected = await reactCorrectnessAdapter.collect(run);
    const result = await observationCheckResult(
      "reactCorrectness",
      collected,
      run,
      true,
    );

    expect(
      result.findings
        .filter(({ rule }) => rule === "react-hooks/rules-of-hooks")
        .map(({ attribution, location }) => ({
          staged: attribution.staged,
          line: location?.startLine,
        })),
    ).toEqual([
      { staged: false, line: 2 },
      { staged: true, line: 6 },
    ]);
  });
});

it.each([
  { id: "reactCorrectness" as const, mode: "react-correctness" as const },
  { id: "reactAccessibility" as const, mode: "react-accessibility" as const },
])(
  "runs file-local $id rules only on changed files for an ordinary source commit",
  async ({ id, mode }) => {
    const { fixtures, run } = await reactContext("react");
    for (const f of [fixtures.baseline, fixtures.staged])
      await f.write("src/untouched.tsx", "export const Untouched=()=> <img/>;");
    const base = {
      ...run,
      baselineInspection: await inspectRepository(fixtures.baseline.root),
      targetInspection: await inspectRepository(fixtures.staged.root),
      policy: run.config.checks[id],
    };
    const observed: string[][] = [];
    const adapter = createReactAdapter(id, mode, {
      createEngine: (options) => ({
        lintFiles: async (patterns) => {
          observed.push(
            typeof patterns === "string" ? [patterns] : [...patterns],
          );
          return failingEslintResults(options.cwd, patterns);
        },
      }),
    });
    await adapter.collect(base);
    expect(observed).toEqual([["src/app.tsx"], ["src/app.tsx"]]);
  },
);

it("checks the old side of clean code only for a base comparison", async () => {
  const { run } = await reactContext("react");
  const roots: string[] = [];
  const adapter = createReactAdapter("reactCorrectness", "react-correctness", {
    createEngine: (options) => ({
      lintFiles: (patterns) => {
        roots.push(options.cwd);
        return Promise.resolve(cleanEslintResults(options.cwd, patterns));
      },
    }),
  });
  await adapter.collect(run);
  expect(roots).toEqual([run.targetInspection.snapshotRoot]);
  roots.length = 0;
  await adapter.collect({ ...run, baseComparison: true });
  expect(roots).toEqual([
    run.targetInspection.snapshotRoot,
    run.baselineInspection.snapshotRoot,
  ]);
});

it.each([
  "always",
  "merge",
  "dependency",
  "configuration",
  "declaration",
] as const)("keeps broad React coverage for %s comparisons", async (reason) => {
  const { fixtures, run, changedFiles } = await reactContext("react");
  for (const f of [fixtures.baseline, fixtures.staged])
    await f.write("src/untouched.tsx", "export const Untouched=()=> <img/>;");
  if (["dependency", "configuration", "declaration"].includes(reason)) {
    const path =
      reason === "dependency"
        ? "package.json"
        : reason === "configuration"
          ? ".zedbeerc.jsonc"
          : "shared.d.ts";
    changedFiles.set(path, { path, status: "modified", addedRanges: [] });
  }
  const config =
    reason === "always"
      ? resolveConfig({
          schemaVersion: 2,
          checks: { reactCorrectness: { when: "always" } },
        })
      : run.config;
  const context = {
    ...run,
    config,
    policy: config.checks.reactCorrectness,
    policyForFile: testFilePolicyResolver(config, run.changeSet),
    baselineInspection: await inspectRepository(fixtures.baseline.root),
    targetInspection: await inspectRepository(fixtures.staged.root),
    ...(reason === "merge" ? { mergeComparison: true } : {}),
  };
  const observed: string[][] = [];
  const adapter = createReactAdapter("reactCorrectness", "react-correctness", {
    createEngine: (options) => ({
      lintFiles: async (patterns) => {
        observed.push(
          typeof patterns === "string" ? [patterns] : [...patterns],
        );
        return failingEslintResults(options.cwd, patterns);
      },
    }),
  });
  await adapter.collect(context);
  expect(observed).toEqual([
    ["src/app.tsx", "src/untouched.tsx"],
    ["src/app.tsx", "src/untouched.tsx"],
  ]);
});

it("preserves canonical React findings against broad analysis, including unchanged debt", async () => {
  const { fixtures, run } = await reactContext("react");
  for (const f of [fixtures.baseline, fixtures.staged])
    await f.write(
      "src/old-debt.tsx",
      "export const Debt=()=>[1,2].map(n=><span>{n}</span>);",
    );
  const context = {
    ...run,
    baselineInspection: await inspectRepository(fixtures.baseline.root),
    targetInspection: await inspectRepository(fixtures.staged.root),
  };
  const selected = await reactCorrectnessAdapter.collect(context);
  const base = await reactCorrectnessAdapter.collect({
    ...context,
    baseComparison: true,
  });
  expect(base.coverageEvidence?.paths).toContain("src/app.tsx");
  expect(base.coverageEvidence?.paths).not.toContain("src/old-debt.tsx");
  expect(selected.coverageEvidence).toBeUndefined();
  const broadPolicy = resolveConfig({
    schemaVersion: 2,
    checks: { reactCorrectness: { when: "always" } },
  }).checks.reactCorrectness;
  const broadContext = { ...context, policy: broadPolicy };
  const broad = await reactCorrectnessAdapter.collect(broadContext);
  expect(
    broad.targetObservations.some(
      (o) => o.location?.file === "src/old-debt.tsx",
    ),
  ).toBe(true);
  expect(
    selected.targetObservations.some(
      (o) => o.location?.file === "src/old-debt.tsx",
    ),
  ).toBe(false);
  const selectedResult = await observationCheckResult(
    "reactCorrectness",
    selected,
    context,
    true,
  );
  const broadResult = await observationCheckResult(
    "reactCorrectness",
    broad,
    broadContext,
    true,
  );
  const { displayResultForPolicy } =
    await import("../../../../src/core/checks/results/display-policy.js");
  expect(
    displayResultForPolicy(
      selectedResult,
      context.policy,
      context.policyForFile,
    )?.findings,
  ).toEqual(
    displayResultForPolicy(
      broadResult,
      broadContext.policy,
      broadContext.policyForFile,
    )?.findings,
  );
});
