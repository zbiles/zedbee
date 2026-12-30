import { cleanEslintResults } from "../../../helpers/eslint-results.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it, vi } from "vitest";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import { ManagedEslintFailure } from "../../../../src/core/checks/results/eslint-failure.js";
import { serializeCheckContext } from "../../../../src/core/checks/contract/serialized-context.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";
import { sanitizeCheckResult } from "../../../../src/core/checks/results/sanitize-result.js";
import { renderJson } from "../../../../src/features/reports/domain/formats/json.js";
import { createReport } from "../../../helpers/scan-report.js";
import type { CheckIncompleteError } from "../../../../src/core/checks/results/incomplete-error.js";
import {
  createLintAdapter,
  lintAdapter,
} from "../../../../src/features/lint/domain/lint-adapter.js";
import { createManagedEslint } from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { changes, pair, context } from "./lint-adapter-fixture.js";

describe("lintAdapter", () => {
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
                  "../../check-engine/data/runner/fixtures/lint-failure-worker.mjs",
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
});
