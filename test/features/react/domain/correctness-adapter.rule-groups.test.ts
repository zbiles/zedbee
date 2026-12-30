import type { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import {
  createManagedEslint,
  type ManagedEslintOptions,
} from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { CheckIncompleteError } from "../../../../src/core/checks/failures/incomplete-error.js";
import { createReactAdapter } from "../../../../src/features/react/domain/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { reactContext } from "./correctness-adapter-fixture.js";

async function groupedReactContext(): Promise<CheckRunContext> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      dependencies: { react: "19.0.0", "react-dom": "19.0.0" },
    });
  }
  await staged.write("src/a.tsx", "export const A = () => <main />;\n");
  await staged.write("test/b.tsx", "export const B = () => <main />;\n");
  const changedFiles = new Map<string, ChangedFile>([
    [
      "src/a.tsx",
      {
        path: "src/a.tsx",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ],
    [
      "test/b.tsx",
      {
        path: "test/b.tsx",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ],
  ]);
  const changeSet: ChangeSet = {
    files: changedFiles,
    isEmpty: false,
    containsAddedLine: () => true,
  };
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "recommended",
    checks: {
      reactCorrectness: { rules: { "react/jsx-key": "error" } },
    },
    overrides: [
      {
        files: ["test/**"],
        checks: {
          reactCorrectness: { rules: { "react/jsx-key": "off" } },
        },
      },
    ],
  });
  return {
    repositoryRoot: live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: baseline.root,
      targetDir: staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(baseline.root),
    targetInspection: await inspectRepository(staged.root),
    target: { id: ".", kind: "workspace", relativeRoot: "." },
    policy: config.checks.reactCorrectness,
    policyForFile: testFilePolicyResolver(config, changeSet),
    signal: new AbortController().signal,
  };
}

describe("reactCorrectnessAdapter", () => {
  it("applies grouped per-file rules with identical patches on both snapshot sides", async () => {
    const { fixtures, changedFiles, run } = await reactContext("react");
    const clean =
      "export const App = () => [1].map(value => <span key={value}>{value}</span>);\n";
    const violating =
      "export const App = () => [1].map(value => <span>{value}</span>);\n";
    for (const fixture of [fixtures.baseline, fixtures.live]) {
      await fixture.write("src/app.tsx", clean);
      await fixture.write("test/app.test.tsx", clean);
    }
    await fixtures.staged.write("src/app.tsx", violating);
    await fixtures.staged.write("test/app.test.tsx", violating);
    changedFiles.set("src/app.tsx", {
      path: "src/app.tsx",
      status: "modified",
      addedRanges: [{ start: 1, end: 1 }],
    });
    changedFiles.set("test/app.test.tsx", {
      path: "test/app.test.tsx",
      status: "modified",
      addedRanges: [{ start: 1, end: 1 }],
    });
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        reactCorrectness: { rules: { "react/jsx-key": "error" } },
      },
      overrides: [
        {
          files: ["test/**"],
          checks: {
            reactCorrectness: { rules: { "react/jsx-key": "off" } },
          },
        },
      ],
    });
    const context: CheckRunContext = {
      ...run,
      config,
      baselineInspection: await inspectRepository(fixtures.baseline.root),
      targetInspection: await inspectRepository(fixtures.staged.root),
      policy: config.checks.reactCorrectness,
      policyForFile: testFilePolicyResolver(config, run.changeSet),
    };
    const factoryCalls: ManagedEslintOptions[] = [];
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => {
          factoryCalls.push(options);
          return createManagedEslint(options);
        },
      },
    );

    const collected = await adapter.collect(context);

    expect(
      collected.targetObservations
        .filter(({ rule }) => rule === "react/jsx-key")
        .map(({ location }) => location?.file),
    ).toEqual(["src/app.tsx"]);
    expect(factoryCalls).toHaveLength(4);
    for (const inspection of [
      context.baselineInspection,
      context.targetInspection,
    ]) {
      expect(
        factoryCalls
          .filter(({ cwd }) => cwd === inspection.snapshotRoot)
          .map(({ ruleOverrides }) => ruleOverrides),
      ).toEqual([{ "react/jsx-key": "error" }, { "react/jsx-key": "off" }]);
    }
  });

  it("reports a precise incomplete path without retrying a failed correctness group", async () => {
    const { run } = await reactContext("react");
    let factoryCalls = 0;
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => {
          factoryCalls += 1;
          return {
            async lintFiles() {
              if (options.cwd === run.targetInspection.snapshotRoot) {
                throw new Error("engine failure");
              }
              return [];
            },
          };
        },
      },
    );

    await expect(adapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "REACT_CORRECTNESS_ANALYSIS_FAILED",
      path: "src/app.tsx",
    });
    expect(factoryCalls).toBe(2);
  });

  it("does not create or start a later React rule group after the first rejects", async () => {
    const run = await groupedReactContext();
    let rejectFirst: (error: Error) => void = () => undefined;
    const firstResult = new Promise<never>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let markFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const created: string[] = [];
    const started: string[][] = [];
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => {
          if (options.cwd === run.targetInspection.snapshotRoot) {
            created.push(String(options.ruleOverrides?.["react/jsx-key"]));
          }
          return {
            async lintFiles(patterns) {
              const files =
                typeof patterns === "string" ? [patterns] : patterns;
              if (options.cwd !== run.targetInspection.snapshotRoot) return [];
              started.push([...files]);
              if (started.length === 1) {
                markFirstStarted();
                return firstResult;
              }
              return [];
            },
          };
        },
      },
    );

    const collected = adapter.collect(run);
    await firstStarted;
    rejectFirst(new Error("first group failed"));
    await expect(collected).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "REACT_CORRECTNESS_ANALYSIS_FAILED",
      path: "src/a.tsx",
    });
    expect(created).toEqual(["error"]);
    expect(started).toEqual([["src/a.tsx"]]);
  });

  it("stops before the next React rule group when the run is aborted", async () => {
    const base = await groupedReactContext();
    const controller = new AbortController();
    const run: CheckRunContext = { ...base, signal: controller.signal };
    const created: string[] = [];
    const started: string[][] = [];
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => {
          if (options.cwd === run.targetInspection.snapshotRoot) {
            created.push(String(options.ruleOverrides?.["react/jsx-key"]));
          }
          return {
            async lintFiles(patterns) {
              const files =
                typeof patterns === "string" ? [patterns] : patterns;
              if (options.cwd === run.targetInspection.snapshotRoot) {
                started.push([...files]);
                if (started.length === 1) controller.abort();
              }
              return [];
            },
          };
        },
      },
    );

    await expect(adapter.collect(run)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(created).toEqual(["error"]);
    expect(started).toEqual([["src/a.tsx"]]);
  });

  it("awaits both React sides and uses stable baseline-first failure precedence", async () => {
    const { run } = await reactContext("react");
    let rejectBaseline: (error: Error) => void = () => undefined;
    const baselineResult = new Promise<never>((_resolve, reject) => {
      rejectBaseline = reject;
    });
    let rejectTarget: (error: Error) => void = () => undefined;
    const targetResult = new Promise<never>((_resolve, reject) => {
      rejectTarget = reject;
    });
    let markBaselineStarted: () => void = () => undefined;
    const baselineStarted = new Promise<void>((resolve) => {
      markBaselineStarted = resolve;
    });
    let markTargetStarted: () => void = () => undefined;
    const targetStarted = new Promise<void>((resolve) => {
      markTargetStarted = resolve;
    });
    const baselineFailure = new CheckIncompleteError({
      code: "BASELINE_REACT_FAILED",
      message: "Baseline React group failed.",
      path: "src/app.tsx",
      remediation: "Retry the baseline React group.",
    });
    const targetFailure = new CheckIncompleteError({
      code: "TARGET_REACT_FAILED",
      message: "Target React group failed.",
      path: "src/app.tsx",
      remediation: "Retry the target React group.",
    });
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => ({
          async lintFiles() {
            if (options.cwd === run.baselineInspection.snapshotRoot) {
              markBaselineStarted();
              return baselineResult;
            }
            markTargetStarted();
            return targetResult;
          },
        }),
      },
    );

    let collectionSettled = false;
    const outcome = adapter.collect(run).then(
      () => {
        collectionSettled = true;
        return undefined;
      },
      (error: unknown) => {
        collectionSettled = true;
        return error;
      },
    );
    await Promise.all([baselineStarted, targetStarted]);
    rejectTarget(targetFailure);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const settledBeforeBaseline = collectionSettled;
    rejectBaseline(baselineFailure);
    const error = await outcome;

    expect(settledBeforeBaseline).toBe(false);
    expect(error).toMatchObject({
      name: "CheckIncompleteError",
      code: "BASELINE_REACT_FAILED",
      path: "src/app.tsx",
    });
  });

  it("skips effective-off files before React version resolution or engine creation", async () => {
    const { run } = await reactContext("react");
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      overrides: [
        {
          files: ["src/**"],
          checks: { reactCorrectness: { severity: "off" } },
        },
      ],
    });
    const context: CheckRunContext = {
      ...run,
      config,
      policy: config.checks.reactCorrectness,
      policyForFile: testFilePolicyResolver(config, run.changeSet),
    };
    let engineCalls = 0;
    let resolverCalls = 0;
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: () => {
          engineCalls += 1;
          throw new Error("engine should not be created");
        },
        createVersionResolver: async () => {
          resolverCalls += 1;
          throw new Error("React version should not be resolved");
        },
      },
    );

    await expect(adapter.collect(context)).resolves.toMatchObject({
      baselineObservations: [],
      targetObservations: [],
    });
    expect(engineCalls).toBe(0);
    expect(resolverCalls).toBe(0);
  });

  it("starts target lint before baseline lint completes", async () => {
    const { run } = await reactContext("react");
    let markTargetStarted: () => void = () => undefined;
    const targetStarted = new Promise<void>((resolve) => {
      markTargetStarted = resolve;
    });
    let targetStartedWhileBaselineHeld = false;
    const engineFactory = (
      options: ManagedEslintOptions,
    ): Pick<ESLint, "lintFiles"> => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          if (options.cwd === run.baselineInspection.snapshotRoot) {
            await targetStarted;
            targetStartedWhileBaselineHeld = true;
          } else if (options.cwd === run.targetInspection.snapshotRoot) {
            markTargetStarted();
          }
          return engine.lintFiles(patterns);
        },
      };
    };
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      { createEngine: engineFactory },
    );

    const result = await adapter.collect(run);

    expect(targetStartedWhileBaselineHeld).toBe(true);
    expect(result.targetObservations).toContainEqual(
      expect.objectContaining({ rule: "react-hooks/rules-of-hooks" }),
    );
  });
});
