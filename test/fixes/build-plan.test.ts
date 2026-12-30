import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { Finding } from "../../src/findings/types.js";
import { buildFixPlan } from "../../src/fixes/build-plan.js";
import { renderFixPlanJson } from "../../src/fixes/public-plan.js";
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

const blockingFinding: Finding = {
  id: "lint-finding",
  check: "lint",
  rule: "no-unused-vars",
  severity: "error",
  message: "Value is never used.",
  location: { file: "src/value.ts", startLine: 1 },
  attribution: {
    kind: "range-overlap",
    staged: true,
    evidence: ["src/value.ts:1"],
  },
};

describe("buildFixPlan", () => {
  it("keeps the plan clear when every blocking finding has an applicable fix", async () => {
    const files = await fixture();
    const calls: string[] = [];

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["lint"],
      dependencies: planDependencies(files, calls, {
        evaluate: () => ({
          exitCode: 1,
          outcome: "blocked",
          results: [{ ...completed, findings: [blockingFinding] }],
          summary: {
            passed: 0,
            warnings: 0,
            failed: 1,
            incomplete: 0,
            findings: [blockingFinding],
          },
        }),
      }),
    });

    expect(plan.publicPlan.exitCode).toBe(0);
    expect(plan.publicPlan.items).toEqual([
      expect.objectContaining({
        checkId: "lint",
        findingIds: [blockingFinding.id],
        status: "applicable",
      }),
    ]);
    expect(calls).toEqual(["cleanup"]);
  });

  it("keeps a blocking non-fixable finding in the plan exit status", async () => {
    const files = await fixture();
    const calls: string[] = [];

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["lint"],
      dependencies: planDependencies(files, calls, {
        dispatch: async () => [
          {
            result: completed,
            policy: config.checks.lint,
            target: { id: ".", kind: "repository", relativeRoot: "." },
            fixCandidates: [],
          },
        ],
        evaluate: () => ({
          exitCode: 1,
          outcome: "blocked",
          results: [{ ...completed, findings: [blockingFinding] }],
          summary: {
            passed: 0,
            warnings: 0,
            failed: 1,
            incomplete: 0,
            findings: [blockingFinding],
          },
        }),
      }),
    });

    expect(plan.publicPlan.exitCode).toBe(1);
    expect(plan.publicPlan.items).toEqual([]);
    expect(plan.candidates).toEqual([]);
    expect(calls).toEqual(["cleanup"]);
  });

  it("builds a deeply immutable source-free plan from a fresh fix-collecting staged analysis", async () => {
    const files = await fixture();
    const calls: string[] = [];

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["formatting", "lint", "reactCorrectness"],
      dependencies: planDependencies(files, calls),
    });

    expect(plan.publicPlan).toMatchObject({
      target: "index",
      selectedChecks: ["formatting", "lint", "reactCorrectness"],
      summary: { fixes: 2, files: 1, blocking: 1, warnings: 0, skipped: 0 },
    });
    expect(plan.publicPlan.items).toEqual([
      expect.objectContaining({ checkId: "formatting", scope: "working-file" }),
      expect.objectContaining({ checkId: "lint", scope: "finding" }),
    ]);
    expect(plan.workingFiles.get("src/value.ts")).toMatchObject({
      content: "const answer=42\n",
      hasUnstagedChanges: false,
    });
    expect(Object.isFrozen(plan.publicPlan)).toBe(true);
    expect(Object.isFrozen(plan.publicPlan.items)).toBe(true);
    expect(calls).toEqual(["cleanup"]);

    const json = renderFixPlanJson(plan.publicPlan);
    expect(json).not.toContain("baseSource");
    expect(json).not.toContain("replacement");
    expect(json).not.toContain(files.root);

    const hostileJson = renderFixPlanJson({
      ...plan.publicPlan,
      baseSource: "do not serialize source",
      replacement: "do not serialize replacement",
      repositoryRoot: files.root,
    } as typeof plan.publicPlan);
    expect(hostileJson).not.toContain("do not serialize");
    expect(hostileJson).not.toContain(files.root);
  });

  it("dispatches only the strictly selected supported check", async () => {
    const files = await fixture();
    const calls: string[] = [];

    const plan = await buildFixPlan({
      repositoryRoot: files.root,
      selectedChecks: ["lint"],
      dependencies: planDependencies(files, calls, {
        dispatch: async (adapters) => {
          expect(adapters.map((adapter) => adapter.id)).toEqual(["lint"]);
          return [];
        },
      }),
    });

    expect(plan.publicPlan).toMatchObject({
      selectedChecks: ["lint"],
      summary: { fixes: 0, files: 0, blocking: 0, warnings: 0, skipped: 0 },
    });
    expect(calls).toEqual(["cleanup"]);
  });

  it("rejects a non-fixable runtime selector at the builder boundary", async () => {
    const files = await fixture();

    await expect(
      buildFixPlan({
        repositoryRoot: files.root,
        selectedChecks: ["types" as "lint"],
        dependencies: planDependencies(files, []),
      }),
    ).rejects.toThrow("supported managed fix check");
  });

  it("uses the indexed configuration when the working copy disables a fix", async () => {
    const repository = await createGitRepository("zedbee-fix-indexed-config-");
    const strictConfig = {
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: "error",
        lint: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
      },
    } as const;
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify(strictConfig)}\n`,
    );
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.git(["add", "--", ".zedbeerc.jsonc", "src/value.js"]);
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        ...strictConfig,
        checks: { ...strictConfig.checks, formatting: "off" },
      })}\n`,
    );

    const plan = await buildFixPlan({
      repositoryRoot: repository.root,
      selectedChecks: ["formatting"],
    });

    expect(plan.candidates).toEqual([
      expect.objectContaining({
        kind: "format-file",
        checkId: "formatting",
        file: "src/value.js",
      }),
    ]);
  });
});
