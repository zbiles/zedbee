import type { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { CheckIncompleteError } from "../../../../src/core/checks/failures/incomplete-error.js";
import {
  createLintAdapter,
  lintAdapter,
} from "../../../../src/features/lint/domain/lint-adapter.js";
import {
  createManagedEslint,
  type ManagedEslintOptions,
} from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { changes, pair, context } from "./lint-adapter-fixture.js";

describe("lintAdapter", () => {
  it("plans target-only official fixes with the same grouped per-file rules as analysis", async () => {
    const fixtures = await pair();
    const clean = "export const value = 1;\n";
    const fixable = "export const value = 1;;\n";
    for (const fixture of [fixtures.baseline, fixtures.live]) {
      await fixture.write("src/value.js", clean);
      await fixture.write("test/value.test.js", fixable);
    }
    await fixtures.staged.write("src/value.js", fixable);
    await fixtures.staged.write("test/value.test.js", fixable);
    const changeSet = changes([
      {
        path: "src/value.js",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const base = await context(fixtures, changeSet);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: { rules: { "no-extra-semi": "error" } } },
      overrides: [
        {
          files: ["test/**"],
          checks: { lint: { rules: { "no-extra-semi": "off" } } },
        },
      ],
    });
    const run: CheckRunContext = {
      ...base,
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };
    const adapter = createLintAdapter();
    const collected = await adapter.collect(run);
    const result = await observationCheckResult("lint", collected, run, true);
    const finding = result.findings.find(
      ({ rule, location }) =>
        rule === "no-extra-semi" && location?.file === "src/value.js",
    );

    expect(finding).toBeDefined();
    await expect(adapter.planFixes?.(run, [finding!])).resolves.toEqual([
      expect.objectContaining({
        checkId: "lint",
        file: "src/value.js",
        baseSource: fixable,
        edits: [expect.objectContaining({ findingId: finding!.id })],
      }),
    ]);
  });

  it("applies per-file rules in grouped engines and reuses target rename policy on both sides", async () => {
    const fixtures = await pair();
    const safe = "/* global console */\nconsole.log('safe');\n";
    const renamed = "/* global console */\nconsole.log('renamed');\n";
    for (const fixture of [fixtures.baseline, fixtures.live]) {
      await fixture.write("src/app.js", safe);
      await fixture.write("src/old.js", renamed);
    }
    await fixtures.staged.write("src/app.js", safe);
    await fixtures.staged.write("test/new.test.js", renamed);
    const changeSet = changes([
      {
        path: "src/app.js",
        status: "modified",
        addedRanges: [{ start: 2, end: 2 }],
      },
      {
        path: "test/new.test.js",
        previousPath: "src/old.js",
        status: "renamed",
        addedRanges: [],
      },
    ]);
    const base = await context(fixtures, changeSet);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: { rules: { "no-console": "error" } } },
      overrides: [
        {
          files: ["test/**"],
          checks: { lint: { rules: { "no-console": "off" } } },
        },
      ],
    });
    const run: CheckRunContext = {
      ...base,
      baseComparison: true,
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };
    const factoryCalls: ManagedEslintOptions[] = [];
    const lintCalls: {
      readonly cwd: string;
      readonly files: readonly string[];
    }[] = [];
    const adapter = createLintAdapter((options) => {
      factoryCalls.push(options);
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          const files = typeof patterns === "string" ? [patterns] : patterns;
          lintCalls.push({ cwd: options.cwd, files: [...files] });
          return engine.lintFiles(patterns);
        },
      } satisfies Pick<ESLint, "lintFiles">;
    });

    const collected = await adapter.collect(run);
    expect(collected.coverageEvidence).toEqual({
      kind: "selected",
      paths: ["src/app.js", "src/old.js", "test/new.test.js"],
      total: 3,
    });

    expect(
      collected.targetObservations
        .filter(({ rule }) => rule === "no-console")
        .map(({ location }) => location?.file),
    ).toEqual(["src/app.js"]);
    expect(factoryCalls).toHaveLength(4);
    expect(
      factoryCalls
        .filter(({ cwd }) => cwd === run.baselineInspection.snapshotRoot)
        .map(({ ruleOverrides }) => ruleOverrides),
    ).toEqual([{ "no-console": "error" }, { "no-console": "off" }]);
    expect(
      factoryCalls
        .filter(({ cwd }) => cwd === run.targetInspection.snapshotRoot)
        .map(({ ruleOverrides }) => ruleOverrides),
    ).toEqual([{ "no-console": "error" }, { "no-console": "off" }]);
    expect(lintCalls).toEqual(
      expect.arrayContaining([
        {
          cwd: run.baselineInspection.snapshotRoot,
          files: ["src/old.js"],
        },
        {
          cwd: run.targetInspection.snapshotRoot,
          files: ["test/new.test.js"],
        },
      ]),
    );
  });

  it("skips files whose effective per-file lint policy is off", async () => {
    const fixtures = await pair();
    await fixtures.staged.write(
      "generated/broken.js",
      "export const broken = missingName;\n",
    );
    const changeSet = changes([
      {
        path: "generated/broken.js",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const base = await context(fixtures, changeSet);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      overrides: [
        { files: ["generated/**"], checks: { lint: { severity: "off" } } },
      ],
    });
    const run: CheckRunContext = {
      ...base,
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };

    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it("stops before the next lint rule group when the run is aborted", async () => {
    const fixtures = await pair();
    await fixtures.staged.write("src/a.js", "export const a = 1;\n");
    await fixtures.staged.write("test/b.js", "export const b = 2;\n");
    const changeSet = changes([
      {
        path: "src/a.js",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
      {
        path: "test/b.js",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const base = await context(fixtures, changeSet);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: { rules: { "no-console": "error" } } },
      overrides: [
        {
          files: ["test/**"],
          checks: { lint: { rules: { "no-console": "off" } } },
        },
      ],
    });
    const controller = new AbortController();
    const run: CheckRunContext = {
      ...base,
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
      signal: controller.signal,
    };
    const started: string[][] = [];
    const adapter = createLintAdapter((options) => ({
      async lintFiles(patterns) {
        const files = typeof patterns === "string" ? [patterns] : patterns;
        if (options.cwd === run.targetInspection.snapshotRoot) {
          started.push([...files]);
          if (started.length === 1) controller.abort();
        }
        return [];
      },
    }));

    await expect(adapter.collect(run)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(started).toEqual([["src/a.js"]]);
  });

  it("does not start a later lint rule group after the first group rejects", async () => {
    const fixtures = await pair();
    await fixtures.staged.write("src/a.js", "export const a = 1;\n");
    await fixtures.staged.write("test/b.js", "export const b = 2;\n");
    const changeSet = changes([
      {
        path: "src/a.js",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
      {
        path: "test/b.js",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const base = await context(fixtures, changeSet);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: { rules: { "no-console": "error" } } },
      overrides: [
        {
          files: ["test/**"],
          checks: { lint: { rules: { "no-console": "off" } } },
        },
      ],
    });
    const run: CheckRunContext = {
      ...base,
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };
    let rejectFirst: (error: Error) => void = () => undefined;
    const firstResult = new Promise<never>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let markFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const started: string[][] = [];
    const adapter = createLintAdapter((options) => ({
      async lintFiles(patterns) {
        const files = typeof patterns === "string" ? [patterns] : patterns;
        if (options.cwd !== run.targetInspection.snapshotRoot) return [];
        started.push([...files]);
        if (started.length === 1) {
          markFirstStarted();
          return firstResult;
        }
        return [];
      },
    }));

    const collected = adapter.collect(run);
    await firstStarted;
    rejectFirst(new Error("first group failed"));
    await expect(collected).rejects.toThrow("Managed lint analysis failed.");
    expect(started).toEqual([["src/a.js"]]);
  });

  it("awaits both started sides and rejects in stable baseline-first order", async () => {
    const fixtures = await pair();
    await fixtures.baseline.write("src/old.js", "export const value = 1;\n");
    await fixtures.staged.write("test/new.js", "export const value = 2;\n");
    const changeSet = changes([
      {
        path: "test/new.js",
        previousPath: "src/old.js",
        status: "renamed",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const run = await context(fixtures, changeSet);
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
      code: "BASELINE_GROUP_FAILED",
      message: "Baseline group failed.",
      path: "src/old.js",
      remediation: "Retry the baseline group.",
    });
    const targetFailure = new CheckIncompleteError({
      code: "TARGET_GROUP_FAILED",
      message: "Target group failed.",
      path: "test/new.js",
      remediation: "Retry the target group.",
    });
    const adapter = createLintAdapter((options) => ({
      async lintFiles() {
        if (options.cwd === run.baselineInspection.snapshotRoot) {
          markBaselineStarted();
          return baselineResult;
        }
        markTargetStarted();
        return targetResult;
      },
    }));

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
      code: "BASELINE_GROUP_FAILED",
      path: "src/old.js",
    });
  });
});
