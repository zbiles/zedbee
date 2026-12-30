import { projectLintScopeIsNarrow } from "../../../src/checks/eslint/project/scope.js";
import { cleanEslintResults } from "../../helpers/eslint-results.js";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it, vi } from "vitest";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../src/findings/analysis-reuse.js";
import { ManagedEslintFailure } from "../../../src/checks/eslint/failure.js";
import { serializeCheckContext } from "../../../src/checks/runner/context.js";
import { createLocalAnalyzerExecutor } from "../../../src/checks/runner/executor.js";
import { sanitizeCheckResult } from "../../../src/checks/results/sanitize-result.js";
import { renderJson } from "../../../src/reports/formats/json.js";
import { createReport } from "../../helpers/scan-report.js";
import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { observationCheckResult } from "../../../src/checks/results/observation-result.js";
import { CheckIncompleteError } from "../../../src/checks/results/incomplete-error.js";
import {
  createLintAdapter,
  lintAdapter,
} from "../../../src/checks/eslint/lint-adapter.js";
import {
  createManagedEslint,
  type ManagedEslintOptions,
} from "../../../src/checks/eslint/load-engine.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet, ChangedFile } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import {
  createInspectionFixture,
  type InspectionFixture,
} from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

const target: CheckTarget = { id: ".", kind: "workspace", relativeRoot: "." };

function changes(files: readonly ChangedFile[]): ChangeSet {
  const map = new Map(files.map((file) => [file.path, file]));
  return {
    files: map,
    isEmpty: map.size === 0,
    containsAddedLine(file, line) {
      return (
        map
          .get(file)
          ?.addedRanges.some(
            (range) => line >= range.start && line <= range.end,
          ) ?? false
      );
    },
  };
}

async function pair(): Promise<{
  baseline: InspectionFixture;
  staged: InspectionFixture;
  live: InspectionFixture;
}> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
  }
  return { baseline, staged, live };
}

async function context(
  fixtures: Awaited<ReturnType<typeof pair>>,
  changeSet: ChangeSet,
): Promise<CheckRunContext> {
  const config = resolveConfig({ schemaVersion: 1, profile: "recommended" });
  return {
    repositoryRoot: fixtures.live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: fixtures.baseline.root,
      targetDir: fixtures.staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(fixtures.baseline.root),
    targetInspection: await inspectRepository(fixtures.staged.root),
    target,
    policy: config.checks.lint,
    policyForFile: testFilePolicyResolver(config, changeSet),
    signal: new AbortController().signal,
  };
}

describe("lintAdapter", () => {
  it("widens project lint when a config imports a local workspace package", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("package.json", {
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      });
      await fixture.writeJson("packages/rules/package.json", {
        name: "@local/rules",
        private: true,
      });
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "@local/rules/config"; export default rules;\n',
      );
      await fixture.write("packages/rules/index.js", "export default [];\n");
      await fixture.write("app.js", "export const app = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("keeps project lint narrow for a proven installed external config dependency", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "external-config"; export default rules;\n',
      );
      await fixture.write("app.js", "export const app = 1;\n");
    }
    await fixtures.live.writeJson("node_modules/external-config/package.json", {
      name: "external-config",
    });
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(true);
  });

  it("widens project lint for a package self-reference to a changed helper", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("package.json", {
        name: "review-lint",
        private: true,
        exports: { "./rules": "./rules.mjs" },
      });
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "review-lint/rules"; export default rules;\n',
      );
      await fixture.write("rules.mjs", "export default [];\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "rules.mjs",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for absolute or unproven bare config imports", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "/tmp/rules.mjs"; export default rules;\n',
      );
      await fixture.write("app.js", "export const app = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for mixed source and non-source input edits", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("eslint.config.mjs", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
      await fixture.write("policy.md", "old\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "policy.md",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint when config imports use package aliases", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "#rules"; export default rules;\n',
      );
      await fixture.write("rules.mjs", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "rules.mjs",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for a local helper imported by its config", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.js",
        'import rules from "./lint-rules.js"; export default rules;\n',
      );
      await fixture.write("lint-rules.js", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "lint-rules.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("passes only changed source endpoints to both ESLint snapshots", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/changed.js", "export const value = 1;\n");
      await fixture.write("src/unrelated.js", "const unused = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/changed.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    const calls: string[][] = [];
    const adapter = createLintAdapter((options) => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          calls.push(typeof patterns === "string" ? [patterns] : [...patterns]);
          return engine.lintFiles(patterns);
        },
      };
    });
    await adapter.collect(run);
    expect(calls).toEqual([["src/changed.js"], ["src/changed.js"]]);
  });

  it("keeps an ordinary documentation edit from widening source lint", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/changed.js", "export const value = 1;\n");
      await fixture.write("src/unrelated.js", "const unused = 1;\n");
      await fixture.write("README.md", "documentation\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/changed.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "README.md",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    const calls: string[][] = [];
    const adapter = createLintAdapter((options) => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          calls.push(typeof patterns === "string" ? [patterns] : [...patterns]);
          return engine.lintFiles(patterns);
        },
      };
    });
    await adapter.collect(run);
    expect(calls).toEqual([["src/changed.js"], ["src/changed.js"]]);
  });

  it.each(["execution", "startup"] as const)(
    "preserves %s diagnostics from a real worker through source-free JSON",
    async (category) => {
      const fixtures = await pair();
      await fixtures.staged.writeJson(
        "tsconfig.json",
        category === "startup"
          ? { extends: "./missing.json", include: ["src/**/*.ts"] }
          : { include: ["src/**/*.ts"] },
      );
      await fixtures.staged.write("src/first.ts", "export const first = 1;\n");
      await fixtures.staged.write(
        "src/second.ts",
        "export const second = 2;\n",
      );
      const run = await context(fixtures, changes([]));
      const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
      const session = await executor.openSession();
      try {
        const error = (await session
          .run(
            {
              version: 1,
              checkId: "lint",
              operation: "collect",
              context: serializeCheckContext(run),
            },
            {
              workerEntry: fileURLToPath(
                new URL(
                  "../runner/fixtures/lint-failure-worker.mjs",
                  import.meta.url,
                ),
              ),
            },
          )
          .catch((error: unknown) => error)) as CheckIncompleteError;
        expect(error).toMatchObject({
          code:
            category === "startup"
              ? "TYPESCRIPT_CONFIG_TS5083"
              : "TYPED_LINT_ANALYSIS_FAILED",
          diagnostic: { category, snapshot: "target" },
        });
        const check = sanitizeCheckResult({
          checkId: "lint",
          status: "incomplete",
          findings: [],
          durationMs: 0,
          error: { ...error, message: error.message },
        });
        const json = renderJson(createReport({ checks: [check] }));
        const serialized = JSON.parse(json).checks[0].error;
        expect(serialized.diagnostic).toMatchObject({
          category,
          snapshot: "target",
        });
        if (category === "execution") {
          expect(serialized.paths).toEqual(["src/second.ts"]);
          expect(serialized.diagnostic.failure).toEqual({
            type: "TypeError",
            ruleId: "@typescript-eslint/no-misused-promises",
            reason: "rule-execution-incompatible-types",
          });
          expect(serialized.message).toContain(
            "Cannot read properties of undefined (reading 'some')",
          );
        }
        expect(json).not.toMatch(
          /fixture-secret-source-marker|\/private\/fixture|sourceExcerpt|123:45/,
        );
      } finally {
        await session.close();
        await executor.close();
      }
    },
  );

  it("identifies the failing lintText file and rule without copying raw exception data", async () => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write("src/first.ts", "export const first = 1;\n");
    await fixtures.staged.write("src/second.ts", "export const second = 2;\n");
    const run = await context(fixtures, changes([]));
    const crash = Object.assign(
      new TypeError(
        "Cannot read properties of undefined (reading 'some')\nprivate source marker",
      ),
      {
        ruleId: "@typescript-eslint/no-misused-promises",
        filePath: "/private/secret.ts",
        stack:
          "TypeError: secret\n    at hasWellKnownSymbolWithVoidReturn (/private/node_modules/@typescript-eslint/eslint-plugin/dist/rules/no-misused-promises.js:123:45)",
      },
    );
    const lintText = vi
      .spyOn(ESLint.prototype, "lintText")
      .mockImplementation(async (_source, options) => {
        if (options?.filePath?.endsWith("second.ts")) throw crash;
        return [];
      });
    const session = createAnalysisReuseSession();
    try {
      const error = await withAnalysisReuseSession(session, () =>
        lintAdapter.collect(run),
      ).catch((error: unknown) => error);
      expect(error).toMatchObject({
        code: "TYPED_LINT_ANALYSIS_FAILED",
        path: "src/second.ts",
        paths: ["src/second.ts"],
        diagnostic: {
          snapshot: "target",
          failure: {
            type: "TypeError",
            ruleId: "@typescript-eslint/no-misused-promises",
            reason: "rule-execution-incompatible-types",
          },
        },
      });
      expect((error as Error).message).toContain(
        "@typescript-eslint/no-misused-promises",
      );
      expect((error as Error).message).toContain("TypeError");
      expect(JSON.stringify(error)).not.toMatch(
        /private|secret|source marker|123:45/,
      );
    } finally {
      lintText.mockRestore();
      await session.close();
    }
  });

  it("retains batch context when a wrapped failure names a file outside the batch", async () => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write("src/first.ts", "export const first = 1;\n");
    await fixtures.staged.write("src/second.ts", "export const second = 2;\n");
    const run = await context(fixtures, changes([]));
    const adapter = createLintAdapter(() => ({
      async lintFiles() {
        throw new ManagedEslintFailure(
          "outside.ts",
          Object.assign(new Error("secret"), { ruleId: "project/secret" }),
        );
      },
    }));
    const error = await adapter.collect(run).catch((error: unknown) => error);
    expect(error).toMatchObject({ paths: ["src/first.ts", "src/second.ts"] });
    expect((error as CheckIncompleteError).path).toBeUndefined();
    expect(JSON.stringify(error)).not.toMatch(/outside|secret/);
  });

  it("analyzes a Next-style project when generated type include directories are absent", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: {
          strict: true,
          jsx: "preserve",
          moduleResolution: "Bundler",
          module: "ESNext",
        },
        include: [
          "**/*.ts",
          "**/*.tsx",
          "next-env.d.ts",
          ".next/types/**/*.ts",
          ".next/dev/types/**/*.ts",
        ],
        exclude: ["node_modules"],
      });
      await fixture.write("next-env.d.ts", "export {};\n");
      await fixture.write("app/page.tsx", "export const title = 'Page';\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app/page.tsx",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it.each(["baseline", "target"] as const)(
    "reports safe historical %s snapshot and batch context when the typed engine throws",
    async (side) => {
      const fixtures = await pair();
      for (const fixture of [fixtures.baseline, fixtures.staged]) {
        await fixture.writeJson("tsconfig.json", { include: ["src/**/*.ts"] });
        await fixture.write("src/first.ts", "export const first = 1;\n");
        await fixture.write("src/second.ts", "export const second = 2;\n");
      }
      const base = await context(
        fixtures,
        changes([
          {
            path: "src/first.ts",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      );
      const run = {
        ...base,
        snapshots: {
          ...base.snapshots,
          baselineRef: "a".repeat(40),
          targetRef: "b".repeat(40),
        },
      };
      const adapter = createLintAdapter((options) => ({
        async lintFiles(patterns) {
          if (
            options.cwd ===
            (side === "baseline"
              ? run.baselineInspection.snapshotRoot
              : run.targetInspection.snapshotRoot)
          )
            throw new Error("secret source snippet /private/path token=hidden");
          return cleanEslintResults(options.cwd, patterns);
        },
      }));
      const error = await adapter
        .collect(run)
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({
        code: "TYPED_LINT_ANALYSIS_FAILED",
        paths: ["src/first.ts"],
        projectPaths: ["tsconfig.json"],
        diagnostic: {
          checkId: "lint",
          operation: "collect",
          category: "execution",
          snapshot: side,
          engine: { name: "eslint" },
        },
      });
      expect((error as Error).message).toContain(`${side} snapshot`);
      expect((error as Error).message).toContain(
        (side === "baseline" ? "a" : "b").repeat(40),
      );
      expect((error as CheckIncompleteError).remediation).not.toMatch(
        /last commit|staged/,
      );
      expect(JSON.stringify(error)).not.toMatch(
        /secret source|private\/path|hidden/,
      );
    },
  );

  it("identifies a fatal typed parser rejection without exposing parser prose", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", { include: ["src/**/*.ts"] });
      await fixture.write("src/value.ts", "export const value = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    const adapter = createLintAdapter((options) => ({
      async lintFiles(paths) {
        const results = await createManagedEslint(options).lintFiles(paths);
        return results.map((result) => ({
          ...result,
          messages: [
            {
              ruleId: null,
              severity: 2 as const,
              fatal: true,
              line: 0,
              column: 0,
              message: "private source snippet",
            },
          ],
        }));
      },
    }));
    const error = await adapter
      .collect(run)
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({
      code: "TYPED_LINT_ANALYSIS_FAILED",
      path: "src/value.ts",
      paths: ["src/value.ts"],
      projectPaths: ["tsconfig.json"],
      diagnostic: { snapshot: "baseline", category: "execution" },
    });
    expect((error as Error).message).toContain("parser rejected");
    expect(JSON.stringify(error)).not.toContain("private source snippet");
  });

  it("loads separate TypeScript projects in one repository workspace", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      for (const root of [".agents/tool", ".claude/tool"]) {
        await fixture.writeJson(`${root}/tsconfig.json`, {
          compilerOptions: {
            strict: true,
            target: "ES2022",
            module: "ES2022",
            moduleResolution: "Bundler",
          },
          include: ["src/**/*"],
        });
        await fixture.write(
          `${root}/src/value.ts`,
          "export const value: number = 1;\n",
        );
      }
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: ".agents/tool/src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const adapter = createLintAdapter();
    const result = await adapter.collect(run);

    expect(result.baselineObservations).toEqual([]);
    expect(result.targetObservations).toEqual([]);
  });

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
      schemaVersion: 1,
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
      schemaVersion: 1,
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
      schemaVersion: 1,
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
      schemaVersion: 1,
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
      schemaVersion: 1,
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

  it("rejects an out-of-group typed result with a precise incomplete path and no retry", async () => {
    const fixtures = await pair();
    const tsconfig = {
      compilerOptions: { strict: true },
      include: ["src/**/*.ts"],
    };
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", tsconfig);
      await fixture.write("src/value.ts", "export const value = 1;\n");
    }
    const changeSet = changes([
      {
        path: "src/value.ts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const run = await context(fixtures, changeSet);
    let factoryCalls = 0;
    let releaseFactories: () => void = () => undefined;
    const bothFactoriesReady = new Promise<void>((resolve) => {
      releaseFactories = resolve;
    });
    const adapter = createLintAdapter((options) => {
      factoryCalls += 1;
      if (factoryCalls === 2) releaseFactories();
      return {
        async lintFiles(patterns) {
          await bothFactoriesReady;
          return options.cwd === run.targetInspection.snapshotRoot
            ? [
                {
                  filePath: join(options.cwd, "src/unrequested.ts"),
                  messages: [],
                  suppressedMessages: [],
                  errorCount: 0,
                  fatalErrorCount: 0,
                  warningCount: 0,
                  fixableErrorCount: 0,
                  fixableWarningCount: 0,
                  usedDeprecatedRules: [],
                },
              ]
            : cleanEslintResults(options.cwd, patterns);
        },
      };
    });

    await expect(adapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_ANALYSIS_FAILED",
      path: "src/value.ts",
      paths: ["src/value.ts"],
      projectPaths: ["tsconfig.json"],
      diagnostic: {
        category: "invalid-response",
        snapshot: "target",
        operation: "collect",
      },
    });
    expect(factoryCalls).toBe(2);
  });

  it("explains when typed lint cannot build a project for staged TypeScript", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/value.ts", "export const value: number = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPESCRIPT_CONFIG_TS5083",
      path: "tsconfig.json",
      snapshot: "last-commit",
      message: expect.stringContaining("TS5083"),
      remediation:
        "Correct the identified configuration and its contained extends or project references in the failing snapshot, then retry.",
      projectPaths: ["tsconfig.json"],
      diagnostic: {
        category: "startup",
        snapshot: "baseline",
        operation: "collect",
      },
    });
  });

  it("collects managed JavaScript syntax and recommended-rule observations only from explicit snapshot files", async () => {
    const fixtures = await pair();
    await fixtures.staged.write("src/syntax.js", "export const broken = ;\n");
    await fixtures.staged.write(
      "src/value.js",
      "export const value = missingName;\n",
    );
    await fixtures.staged.write(
      "src/not-requested.txt",
      "const ignored = missingName;\n",
    );
    await fixtures.staged.write(
      "eslint.config.mjs",
      `import { writeFileSync } from "node:fs"; writeFileSync("CONFIG_EXECUTED", "yes"); export default [];`,
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/syntax.js",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "src/value.js",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const applicability = await lintAdapter.inspect(run);
    expect(applicability).toMatchObject({
      applies: true,
      requiresBaseline: true,
      targets: [target],
    });
    const collected = await lintAdapter.collect(run);

    expect(collected.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "eslint/parsing-error",
          location: expect.objectContaining({
            file: "src/syntax.js",
            startLine: 1,
          }),
        }),
        expect.objectContaining({
          rule: "no-undef",
          location: expect.objectContaining({
            file: "src/value.js",
            startLine: 1,
          }),
        }),
      ]),
    );
    expect(JSON.stringify(collected)).not.toContain("not-requested.txt");
    await expect(
      access(join(fixtures.staged.root, "CONFIG_EXECUTED")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses type-checked managed rules for staged TypeScript", async () => {
    const fixtures = await pair();
    const config = {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
      include: ["src/**/*.ts"],
    };
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", config);
      await fixture.write(
        "src/job.ts",
        "export async function job(): Promise<void> {}\nvoid job();\n",
      );
    }
    await fixtures.staged.write(
      "src/job.ts",
      [
        "export async function job(): Promise<void> {}",
        "job();",
        'const value: string = "ok"; const asserted = value!;',
        "[1].forEach(async () => { await job(); });",
        "export { asserted };",
        "",
      ].join("\n"),
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/job.ts",
          status: "modified",
          addedRanges: [{ start: 2, end: 3 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);

    expect(collected.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "@typescript-eslint/no-floating-promises",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 2,
          }),
        }),
        expect.objectContaining({
          rule: "@typescript-eslint/no-unnecessary-type-assertion",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 3,
          }),
        }),
        expect.objectContaining({
          rule: "@typescript-eslint/no-misused-promises",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 4,
          }),
        }),
      ]),
    );
  });

  it("accepts snapshot-contained local extends and project-reference paths", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("config/strict.json", {
        compilerOptions: { strict: true, target: "ES2022" },
      });
      await fixture.writeJson("packages/shared/tsconfig.json", {
        compilerOptions: { composite: true },
        files: [],
      });
      await fixture.writeJson("tsconfig.json", {
        extends: "./config/strict.json",
        references: [{ path: "packages/shared" }],
        include: ["src/**/*.ts"],
      });
      await fixture.write("src/value.ts", "export const value: number = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      checkId: "lint",
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it("keeps existing debt unattributed and attributes only a new changed-line finding", async () => {
    const fixtures = await pair();
    await fixtures.baseline.write(
      "src/value.js",
      "const oldDebt = missingOld;\nexport { oldDebt };\n",
    );
    await fixtures.staged.write(
      "src/value.js",
      "const oldDebt = missingOld;\nconst added = missingNew;\nexport { oldDebt, added };\n",
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.js",
          status: "modified",
          addedRanges: [{ start: 2, end: 2 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);
    const result = await observationCheckResult("lint", collected, run, true);

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: "no-undef",
        location: expect.objectContaining({ startLine: 2 }),
        attribution: expect.objectContaining({ kind: "range-overlap" }),
      }),
    ]);
    expect(
      result.findings.find((finding) => finding.location?.startLine === 1)
        ?.attribution.staged,
    ).toBe(false);
  });

  it("reads staged snapshots even when an unstaged working-tree edit fixes the issue", async () => {
    const fixtures = await pair();
    await fixtures.baseline.write("src/value.js", "export const value = 1;\n");
    await fixtures.staged.write(
      "src/value.js",
      "export const value = missingName;\n",
    );
    await fixtures.live.write("src/value.js", "export const value = 1;\n");
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);
    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({ rule: "no-undef" }),
    );
  });

  it.each([
    ["missing", undefined],
    ["malformed", "{ not-json"],
    [
      "escaping extends",
      JSON.stringify({ extends: "../outside.json", include: ["src/**/*.ts"] }),
    ],
    [
      "package extends",
      JSON.stringify({
        extends: "@company/tsconfig",
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping reference",
      JSON.stringify({
        references: [{ path: "../outside" }],
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "absolute files entry",
      JSON.stringify({ files: ["/private/outside.ts"] }),
    ],
    [
      "drive include entry",
      JSON.stringify({ include: ["C:/outside/**/*.ts"] }),
    ],
    [
      "URL include entry",
      JSON.stringify({ include: ["file:///private/outside.ts"] }),
    ],
    [
      "backslash exclude entry",
      JSON.stringify({ include: ["src/**/*.ts"], exclude: ["..\\outside"] }),
    ],
    [
      "escaping baseUrl",
      JSON.stringify({
        compilerOptions: { baseUrl: "../outside" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping paths mapping",
      JSON.stringify({
        compilerOptions: { paths: { "@app/*": ["../outside/*"] } },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping typeRoots",
      JSON.stringify({
        compilerOptions: { typeRoots: ["../outside/types"] },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping rootDirs",
      JSON.stringify({
        compilerOptions: { rootDirs: ["src", "../outside"] },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping rootDir",
      JSON.stringify({
        compilerOptions: { rootDir: "../outside" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "absolute outDir",
      JSON.stringify({
        compilerOptions: { outDir: "/private/build" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "drive declarationDir",
      JSON.stringify({
        compilerOptions: { declarationDir: "C:/build" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping tsBuildInfoFile",
      JSON.stringify({
        compilerOptions: { tsBuildInfoFile: "../cache/build.tsbuildinfo" },
        include: ["src/**/*.ts"],
      }),
    ],
  ])("fails closed when typed lint has %s config", async (label, tsconfig) => {
    const fixtures = await pair();
    await fixtures.staged.write(
      "src/value.ts",
      "export const value: number = 1;\n",
    );
    if (tsconfig !== undefined)
      await fixtures.staged.write("tsconfig.json", `${tsconfig}\n`);
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code:
        label === "missing"
          ? "TYPESCRIPT_CONFIG_TS5083"
          : "TYPESCRIPT_CONFIG_INVALID",
      path: "tsconfig.json",
      snapshot: "staged",
    });
  });

  it("fails incomplete when a safe config cannot initialize typed lint for an inspected file", async () => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["other/**/*.ts"],
    });
    await fixtures.staged.write("src/value.ts", "export const value = 1;\n");
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_PROJECT_MISMATCH",
      paths: ["src/value.ts"],
      projectPaths: ["tsconfig.json"],
    });
  });

  it("explains when typed lint cannot analyze every file in a mixed TypeScript workspace", async () => {
    const fixtures = await pair();
    const nestedConfig = {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "Bundler",
      },
      include: ["src/**/*"],
    };
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tools/tsconfig.json", nestedConfig);
      await fixture.write(
        "tools/src/value.ts",
        "export const value: number = 1;\n",
      );
      await fixture.write(
        "docs/config.mts",
        "export const title: string = 'Docs';\n",
      );
      await fixture.write(
        "docs/theme.ts",
        "export const theme: string = 'light';\n",
      );
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "docs/config.mts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_PROJECT_MISMATCH",
      message:
        "Zedbee found TypeScript files that are not included in any loaded TypeScript project. Typed lint stopped because unrelated project settings could produce inaccurate results.",
      path: "docs/config.mts",
      paths: ["docs/config.mts"],
      snapshot: "last-commit",
      projectPaths: ["tools/tsconfig.json"],
      remediation:
        'Add these files to "files" or "include" in the correct tsconfig.json. If they belong to another project, ensure Zedbee can find that project\'s tsconfig.json. If they are intentionally outside a project, set checks.lint.typeInformation to "when-available" for those files to run basic lint instead.',
    });
  });

  it("runs basic TypeScript lint only when uncovered files explicitly allow it", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tools/tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*"],
      });
      await fixture.write("tools/src/value.ts", "export const value = 1;\n");
      await fixture.write("docs/config.mts", "const unused = 1;\n");
    }
    const changeSet = changes([
      {
        path: "docs/config.mts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const config = resolveConfig({
      schemaVersion: 1,
      overrides: [
        {
          files: ["docs/**"],
          checks: { lint: { typeInformation: "when-available" } },
        },
      ],
    });
    const run = {
      ...(await context(fixtures, changeSet)),
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };

    const adapter = createLintAdapter();
    const result = await adapter.collect(run);

    expect(result.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "@typescript-eslint/no-unused-vars",
          location: expect.objectContaining({ file: "docs/config.mts" }),
        }),
      ]),
    );
    await expect(adapter.planFixes?.(run, [])).resolves.toEqual([]);
  });

  it.each([
    ["escaping relative", "../../outside.ts"],
    ["file URL", "file:///private/outside.ts"],
    ["network URL", "https://example.invalid/outside.ts"],
  ])("rejects a %s staged TypeScript import", async (_label, specifier) => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write(
      "src/value.ts",
      `import { outside } from ${JSON.stringify(specifier)};\nexport const value = outside;\n`,
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 2 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_SETUP_FAILED",
    });
  });

  it("uses the snapshot program for node and installed-package imports", async () => {
    const fixtures = await pair();
    await fixtures.live.symlink(
      join(process.cwd(), "node_modules"),
      "node_modules",
    );
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write(
      "src/value.ts",
      [
        'import type { Stats } from "node:fs";',
        'import type { Linter } from "eslint";',
        "export type Result = Stats | Linter.Config;",
        "",
      ].join("\n"),
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 3 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      checkId: "lint",
      targetObservations: [],
    });
  });
});
