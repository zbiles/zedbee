import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckExecutionResult } from "../../src/checks/contract/adapter.js";
import { buildFixPlan } from "../../src/fixes/build-plan.js";
import { renderFixPlanJson } from "../../src/fixes/public-plan.js";
import { applyFixPlan } from "../../src/fixes/apply-plan.js";
import { DEFAULT_FORMATTING_SETTINGS } from "../../src/configuration/checks/formatting.js";
import { createGitRepository } from "../helpers/git-repository.js";
import {
  directories,
  config,
  completed,
  fixture,
  planDependencies,
} from "./build-plan-fixture.js";

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("buildFixPlan", () => {
  it("keeps completed fixes while reporting incomplete and not-applicable providers", async () => {
    const files = await fixture();
    const calls: string[] = [];
    const formatting: CheckExecutionResult = {
      result: {
        checkId: "formatting",
        status: "completed",
        durationMs: 1,
        findings: [],
      },
      policy: config.checks.formatting,
      fixCandidates: [
        {
          kind: "format-file",
          checkId: "formatting",
          file: "src/value.ts",
          findingIds: ["format-finding"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ],
    };
    const incomplete: CheckExecutionResult = {
      result: {
        checkId: "lint",
        status: "incomplete",
        durationMs: 1,
        findings: [],
        error: {
          code: "TYPED_LINT_ANALYSIS_FAILED",
          diagnostic: {
            checkId: "lint",
            operation: "planFixes",
            category: "execution",
            engine: { name: "eslint" },
          },
          message: "Typed lint analysis could not inspect this file.",
          path: "src/value.ts",
          remediation:
            "Correct the TypeScript project setup and run Zedbee again.",
        },
      },
      policy: config.checks.lint,
      fixCandidates: [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: "const answer=42\n",
          edits: [
            {
              findingId: "unusable-finding",
              severity: "error",
              start: 6,
              end: 12,
              replacement: "result",
            },
          ],
        },
      ],
    };
    const completedLint: CheckExecutionResult = {
      result: {
        checkId: "lint",
        status: "completed",
        durationMs: 1,
        findings: [],
      },
      policy: config.checks.lint,
      fixCandidates: [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: "const answer=42\n",
          edits: [
            {
              findingId: "completed-but-untrustworthy",
              severity: "error",
              start: 6,
              end: 12,
              replacement: "result",
            },
          ],
        },
      ],
    };
    const notApplicable: CheckExecutionResult = {
      result: {
        checkId: "reactCorrectness",
        status: "skipped",
        durationMs: 0,
        findings: [],
        skipReason: "No React renderer detected",
      },
      policy: config.checks.reactCorrectness,
    };

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["formatting", "lint", "reactCorrectness"],
      dependencies: planDependencies(files, calls, {
        dispatch: async () => [
          formatting,
          completedLint,
          incomplete,
          notApplicable,
        ],
      }),
    });

    expect(plan.publicPlan.exitCode).toBe(1);
    expect(plan.publicPlan.summary.fixes).toBe(1);
    expect(plan.publicPlan.items).toEqual([
      expect.objectContaining({
        checkId: "formatting",
        file: "src/value.ts",
        scope: "working-file",
      }),
    ]);
    expect(plan.publicPlan.checks).toEqual([
      {
        checkId: "formatting",
        status: "completed",
        fixes: 1,
        issues: [],
      },
      {
        checkId: "lint",
        status: "incomplete",
        fixes: 0,
        issues: [
          {
            code: "TYPED_LINT_ANALYSIS_FAILED",
            diagnostic: {
              checkId: "lint",
              operation: "planFixes",
              category: "execution",
              engine: { name: "eslint" },
            },
            message: "Typed lint analysis could not inspect this file.",
            path: "src/value.ts",
            remediation:
              "Correct the TypeScript project setup and run Zedbee again.",
          },
        ],
      },
      {
        checkId: "reactCorrectness",
        status: "not-applicable",
        fixes: 0,
        issues: [],
        reason: "No React renderer detected",
      },
    ]);
    expect(plan.candidates).toEqual([
      expect.objectContaining({ checkId: "formatting" }),
    ]);
    expect(Object.isFrozen(plan.publicPlan.checks)).toBe(true);
    expect(renderFixPlanJson(plan.publicPlan)).toContain(
      '"code": "TYPED_LINT_ANALYSIS_FAILED"',
    );
    expect(renderFixPlanJson(plan.publicPlan)).not.toContain("replacement");
    expect(calls).toEqual(["cleanup"]);
  });

  it("does not synthesize formatting actions when formatting is incomplete", async () => {
    const files = await fixture();
    const calls: string[] = [];
    const incompleteFormatting: CheckExecutionResult = {
      result: {
        checkId: "formatting",
        status: "incomplete",
        durationMs: 1,
        findings: [],
        error: {
          code: "FORMATTING_FAILED",
          message: "Formatting analysis could not finish.",
        },
      },
      policy: config.checks.formatting,
      policyForFile: (checkId, _path) => config.checks[checkId],
    };
    const completedLint: CheckExecutionResult = {
      result: completed,
      policy: config.checks.lint,
      policyForFile: (checkId, _path) => config.checks[checkId],
      fixCandidates: [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: "const answer=42\n",
          edits: [
            {
              findingId: "lint-finding",
              severity: "error",
              start: 6,
              end: 12,
              replacement: "result",
            },
          ],
        },
      ],
    };

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["formatting", "lint"],
      dependencies: planDependencies(files, calls, {
        dispatch: async () => [incompleteFormatting, completedLint],
      }),
    });

    expect(plan.publicPlan.checks).toEqual([
      expect.objectContaining({
        checkId: "formatting",
        status: "incomplete",
        fixes: 0,
      }),
      expect.objectContaining({
        checkId: "lint",
        status: "completed",
        fixes: 1,
      }),
    ]);
    expect(plan.publicPlan.items.map((item) => item.checkId)).toEqual(["lint"]);
    expect(plan.candidates.map((candidate) => candidate.checkId)).toEqual([
      "lint",
    ]);
    expect(calls).toEqual(["cleanup"]);
  });

  it("collects staged formatter and lint fixes without changing index or working bytes", async () => {
    const repository = await createGitRepository(
      "zedbee-fix-plan-integration-",
    );
    const clean = "export const value = 1;\n";
    const staged = "export const value = 1;;\n";
    const working = "export const value = 1;;;\n";
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", clean);
    await repository.commitAll("baseline");
    await repository.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        checks: {
          formatting: "error",
          lint: {
            severity: "warn",
            rules: { "no-extra-semi": "error" },
          },
          reactCorrectness: "off",
        },
      }),
    );
    await repository.write("src/value.js", staged);
    await repository.git(["add", "--", ".zedbeerc.jsonc", "src/value.js"]);
    await repository.write("src/value.js", working);
    const beforeIndex = await repository.git(["show", ":src/value.js"]);
    const beforeStatus = await repository.git(["status", "--porcelain"]);

    const plan = await buildFixPlan({
      repositoryRoot: repository.root,
      selectedChecks: ["formatting", "lint"],
    });

    expect(plan.candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.js",
          baseSource: staged,
        }),
        expect.objectContaining({
          kind: "format-file",
          checkId: "formatting",
          file: "src/value.js",
        }),
      ]),
    );
    expect(plan.publicPlan.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ checkId: "lint", warnings: 1 }),
        expect.objectContaining({ checkId: "formatting" }),
      ]),
    );
    expect(plan.workingFiles.get("src/value.js")).toMatchObject({
      content: working,
      hasUnstagedChanges: true,
    });
    await expect(repository.read("src/value.js")).resolves.toBe(working);
    await expect(repository.git(["show", ":src/value.js"])).resolves.toEqual(
      beforeIndex,
    );
    await expect(repository.git(["status", "--porcelain"])).resolves.toEqual(
      beforeStatus,
    );
  });

  it("shows an existing exact-edit overlap in the public plan while a safe Git file remains applicable", async () => {
    const repository = await createGitRepository("zedbee-fix-overlap-plan-");
    const clean = "export const value = 1;\n";
    const staged = "export const value = 1;;\n";
    const overlappingWorking = "export const value = 1; /* mine */\n";
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/safe.js", clean);
    await repository.write("src/overlap.js", clean);
    await repository.commitAll("baseline");
    await repository.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        checks: {
          formatting: "off",
          lint: {
            severity: "error",
            rules: { "no-extra-semi": "error" },
          },
          reactCorrectness: "off",
        },
      }),
    );
    await repository.write("src/safe.js", staged);
    await repository.write("src/overlap.js", staged);
    await repository.git([
      "add",
      "--",
      ".zedbeerc.jsonc",
      "src/safe.js",
      "src/overlap.js",
    ]);
    await repository.write("src/overlap.js", overlappingWorking);

    const prepared = await buildFixPlan({
      repositoryRoot: repository.root,
      selectedChecks: ["lint"],
    });

    expect(prepared.publicPlan.summary).toMatchObject({ fixes: 2, skipped: 1 });
    expect(prepared.publicPlan.files).toEqual([
      expect.objectContaining({
        path: "src/overlap.js",
        applicableFixes: 0,
        skippedFixes: 1,
        status: "skipped",
        reasons: ["Working changes overlap a managed exact fix."],
      }),
      expect.objectContaining({
        path: "src/safe.js",
        applicableFixes: 1,
        skippedFixes: 0,
        status: "applicable",
        reasons: [],
      }),
    ]);
    expect(prepared.publicPlan.items).toEqual([
      expect.objectContaining({
        file: "src/overlap.js",
        status: "skipped",
        reason: "Working changes overlap a managed exact fix.",
      }),
      expect.objectContaining({ file: "src/safe.js", status: "applicable" }),
    ]);

    const result = await applyFixPlan(prepared);
    expect(result).toMatchObject({
      exitCode: 1,
      appliedFixes: 1,
      changedFiles: ["src/safe.js"],
      unchangedFiles: ["src/overlap.js"],
      issues: [
        expect.objectContaining({ kind: "conflict", file: "src/overlap.js" }),
      ],
    });
    await expect(repository.read("src/safe.js")).resolves.toBe(clean);
    await expect(repository.read("src/overlap.js")).resolves.toBe(
      overlappingWorking,
    );
  });

  it("reconciles each exact edit and one formatting action with the applied fix count", async () => {
    const files = await fixture();
    const source = "const one=1;;\nconst two=2;;\n";
    await writeFile(join(files.root, "src", "value.ts"), source);
    const firstExtra = source.indexOf(";;") + 1;
    const secondExtra = source.lastIndexOf(";;") + 1;
    const dependencies = planDependencies(files, [], {
      dispatch: async () => [
        {
          result: completed,
          policy: config.checks.lint,
          target: { id: ".", kind: "repository", relativeRoot: "." },
          policyForFile: (checkId, _path) => config.checks[checkId],
          fixCandidates: [
            {
              kind: "exact-file",
              checkId: "lint",
              file: "src/value.ts",
              baseSource: source,
              edits: [
                {
                  findingId: "first",
                  severity: "error",
                  start: firstExtra,
                  end: firstExtra + 1,
                  replacement: "",
                },
                {
                  findingId: "second",
                  severity: "warning",
                  start: secondExtra,
                  end: secondExtra + 1,
                  replacement: "",
                },
              ],
            },
            {
              kind: "format-file",
              checkId: "formatting",
              file: "src/value.ts",
              findingIds: ["format-only"],
              severities: ["warning"],
              settings: DEFAULT_FORMATTING_SETTINGS,
            },
          ],
        },
      ],
    });

    const prepared = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["formatting", "lint"],
      dependencies,
    });
    const result = await applyFixPlan(prepared);

    expect(prepared.publicPlan.summary).toEqual({
      fixes: 3,
      files: 1,
      blocking: 1,
      warnings: 2,
      skipped: 0,
    });
    expect(prepared.publicPlan.items).toEqual([
      expect.objectContaining({
        checkId: "formatting",
        fixes: 1,
        blocking: 0,
        warnings: 1,
      }),
      expect.objectContaining({
        checkId: "lint",
        findingIds: ["first", "second"],
        fixes: 2,
        blocking: 1,
        warnings: 1,
      }),
    ]);
    expect(
      prepared.publicPlan.items.reduce(
        (total, item) => total + (item.fixes ?? 0),
        0,
      ),
    ).toBe(prepared.publicPlan.summary.fixes);
    expect(result.appliedFixes).toBe(prepared.publicPlan.summary.fixes);
    await expect(
      readFile(join(files.root, "src", "value.ts"), "utf8"),
    ).resolves.toBe("const one = 1;\nconst two = 2;\n");
  });
});
