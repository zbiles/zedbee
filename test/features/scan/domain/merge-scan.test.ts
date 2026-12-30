import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";
import { lstat } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { DEFAULT_ANALYSIS_SESSION_DEPENDENCIES } from "../../../../src/features/scan/domain/session/dependencies.js";
import { evaluatePolicy } from "../../../../src/features/scan/domain/policy.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { fixture, scan } from "./merge-scan-fixture.js";

describe("staged merge comparison", () => {
  it("does not open an analyzer session when every check is disabled", async () => {
    const repo = await fixture();
    await repo.git(["switch", "incoming"]);
    await repo.write("incoming.md", "Incoming change");
    await repo.commitAll("incoming change");
    await repo.git(["switch", "main"]);
    await repo.write("main.md", "Main change");
    await repo.commitAll("main change");
    await repo.git(["merge", "--no-commit", "--no-ff", "incoming"]);
    await repo.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        checks: Object.fromEntries(CHECK_IDS.map((id) => [id, "off"])),
      }),
    );
    await repo.git(["add", ".zedbeerc.jsonc"]);

    let opens = 0;
    const report = await runScan({
      repositoryRoot: repo.root,
      merge: "required",
      cache: false,
      executor: {
        async openSession() {
          opens++;
          return {
            async run() {
              throw new Error("No jobs expected");
            },
            async close() {},
          };
        },
        async close() {},
      },
    });

    expect(report.exitCode).toBe(0);
    expect(report.mergeParents).toHaveLength(2);
    expect(opens).toBe(0);
  });

  it.each(["secrets", "deadCode"] as const)(
    "captures the scheduled inputs for %s across merge parents",
    async (checkId) => {
      const repo = await fixture();
      await repo.write(
        "package.json",
        JSON.stringify({
          name: "app",
          devDependencies: { vite: "7" },
        }),
      );
      await repo.write("index.html", "<p>Before entry selection</p>");
      await repo.write(
        ".zedbeerc.jsonc",
        JSON.stringify({
          schemaVersion: 2,
          checks: Object.fromEntries(
            CHECK_IDS.map((id) => [id, id === checkId ? "error" : "off"]),
          ),
        }),
      );
      await repo.commitAll("configure check");
      await repo.git(["branch", "-f", "incoming", "HEAD"]);
      await repo.git(["switch", "incoming"]);
      await repo.write(
        "index.html",
        '<script type="module" src="/summarize.ts"></script>',
      );
      await repo.commitAll("select entry");
      await repo.git(["switch", "main"]);
      await repo.write("README.md", "Application notes");
      await repo.commitAll("notes");
      await repo.git(["merge", "--no-commit", "--no-ff", "incoming"]);

      const local = createLocalAnalyzerExecutor();
      const selections: (readonly string[])[] = [];
      try {
        const report = await runScan({
          repositoryRoot: repo.root,
          merge: "required",
          cache: false,
          executor: {
            openSession(options) {
              for (const selection of options?.sourceSelections ?? [])
                selections.push(selection.paths);
              return local.openSession(options);
            },
            close: () => local.close(),
          },
        });
        expect(report.checks, JSON.stringify(report)).toEqual([
          expect.objectContaining({ checkId, status: "completed" }),
        ]);
        expect(selections).toHaveLength(4);
        for (const paths of selections) {
          expect(paths).toContain("index.html");
          if (checkId === "secrets")
            expect(paths).not.toContain("main-caller.ts");
          else expect(paths).toContain("main-caller.ts");
        }
      } finally {
        await local.close();
      }
    },
  );

  it("blocks a merge when both parent scans fail to load the staged config", async () => {
    const repo = await fixture();
    await repo.git(["switch", "incoming"]);
    await repo.write("incoming.ts", "export const incoming = 1;\n");
    await repo.commitAll("incoming change");
    await repo.git(["switch", "main"]);
    await repo.git(["merge", "--no-commit", "--no-ff", "incoming"]);
    await repo.write(".zedbeerc.jsonc", "invalid");
    await repo.git(["add", ".zedbeerc.jsonc"]);

    const report = await scan(repo.root);
    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      checks: [{ status: "incomplete", error: { code: "CONFIG_INVALID" } }],
    });
  });

  it("prepares the same target once for an octopus merge and cleans every snapshot", async () => {
    const repo = await fixture();
    await repo.git(["branch", "other"]);
    for (const branch of ["main", "incoming", "other"]) {
      await repo.git(["switch", branch]);
      await repo.write(`${branch}.ts`, `export const ${branch} = 1;\n`);
      await repo.commitAll(branch);
    }
    await repo.git(["switch", "main"]);
    const merge = await repo.git([
      "merge",
      "--no-commit",
      "--no-ff",
      "incoming",
      "other",
    ]);
    expect(merge.exitCode, merge.stderr).toBe(0);
    const pairs: { baselineDir: string; targetDir: string }[] = [];
    const dependencies = DEFAULT_ANALYSIS_SESSION_DEPENDENCIES;
    const report = await runScan({
      repositoryRoot: repo.root,
      merge: "required",
      cache: false,
      dependencies: {
        ...dependencies,
        evaluate: evaluatePolicy,
        now: () => new Date(),
        async buildCommitSnapshots(...args) {
          const pair = await dependencies.buildCommitSnapshots(...args);
          pairs.push(pair);
          return pair;
        },
        async buildMergeBaseline(...args) {
          const pair = await dependencies.buildMergeBaseline!(...args);
          pairs.push(pair);
          return pair;
        },
      },
    });
    expect(report).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      summary: { passed: 1 },
    });
    expect(report.mergeParents).toHaveLength(3);
    expect(pairs).toHaveLength(3);
    expect(new Set(pairs.map((pair) => pair.targetDir)).size).toBe(1);
    expect(new Set(pairs.map((pair) => pair.baselineDir)).size).toBe(3);
    for (const pair of pairs) {
      await expect(lstat(pair.baselineDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(lstat(pair.targetDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  });

  it("retains a sanitized merge failure and cleanup diagnosis when private-index removal fails", async () => {
    const repo = await createGitRepository();
    await repo.write("value.ts", "export const value = 1;\n");
    await repo.commitAll("baseline");
    const report = await runScan({
      repositoryRoot: repo.root,
      merge: "required",
      mergeEnvironment: {},
      cache: false,
      dependencies: {
        ...DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
        evaluate: evaluatePolicy,
        now: () => new Date(),
        async captureIndexComparison(...parameters) {
          const selected =
            await DEFAULT_ANALYSIS_SESSION_DEPENDENCIES.captureIndexComparison!(
              ...parameters,
            );
          return {
            ...selected,
            async cleanup() {
              await selected.cleanup();
              throw new Error("private raw cleanup path");
            },
          };
        },
      },
    });
    expect(report.outcome).toBe("incomplete");
    expect(report.checks.map((check) => check.error?.code)).toEqual(
      expect.arrayContaining([
        "MERGE_PARENTS_UNAVAILABLE",
        "SNAPSHOT_CLEANUP_FAILED",
      ]),
    );
    expect(JSON.stringify(report)).not.toContain("private raw cleanup path");
  });
});

it("fails clearly when the merge hook cannot identify incoming parents", async () => {
  const repo = await fixture();
  const report = await runScan({
    repositoryRoot: repo.root,
    merge: "required",
    mergeEnvironment: {},
  });
  expect(report).toMatchObject({
    outcome: "incomplete",
    exitCode: 2,
    checks: [{ error: { code: "MERGE_PARENTS_UNAVAILABLE" } }],
  });
});

it("skips proven independent compiler targets across both mixed merge parents", async () => {
  const { createSeparateCompilerWorkspaces } =
    await import("../../../helpers/separate-compiler-workspaces.js");
  const repo = await createSeparateCompilerWorkspaces({
    "web/src/style.css": "body { margin: 1px; }\n",
    "web/src/data.json": '{"value":1}\n',
    "docs/openapi.yaml": 'openapi: "3.0.0"\n',
    "scripts/check.sh": "#!/bin/sh\nexit 0\n",
  });
  expect((await repo.git(["switch", "-c", "incoming"])).exitCode).toBe(0);
  await repo.write("web/src/index.ts", "export const value = 2;\n");
  await repo.write("web/src/style.css", "body { margin: 2px; }\n");
  await repo.write("web/src/data.json", '{"value":2}\n');
  await repo.commitAll("storefront changes");
  expect((await repo.git(["switch", "main"])).exitCode).toBe(0);
  await repo.write("docs/openapi.yaml", 'openapi: "3.1.0"\n');
  await repo.write("scripts/check.sh", "#!/bin/sh\nexit 1\n");
  await repo.commitAll("API notes and helper");
  expect(
    (await repo.git(["merge", "--no-commit", "--no-ff", "incoming"])).exitCode,
  ).toBe(0);

  const report = await scan(repo.root);
  expect(report.outcome, JSON.stringify(report)).toBe("pass");
  expect(report.mergeParents).toHaveLength(2);
  for (const checkId of ["lint", "types"]) {
    expect(
      report.checks
        .filter((check) => check.checkId === checkId)
        .map(({ target, status, skipReason }) => ({
          target,
          status,
          skipReason,
        })),
    ).toEqual([
      {
        target: "e2e",
        status: "skipped",
        skipReason:
          "Workspace compiler inputs are independent of the selected changes",
      },
      {
        target: "extension",
        status: "skipped",
        skipReason:
          "Workspace compiler inputs are independent of the selected changes",
      },
      { target: "web", status: "completed", skipReason: undefined },
    ]);
  }
});

it("keeps an unchanged workspace that imports changed cross-workspace JSON", async () => {
  const { createSeparateCompilerWorkspaces } =
    await import("../../../helpers/separate-compiler-workspaces.js");
  const repo = await createSeparateCompilerWorkspaces({
    "web/src/data.json": '{"value":"before"}\n',
    "extension/src/index.ts":
      'import data from "../../web/src/data.json"; export const value: string = data.value;\n',
  });
  expect((await repo.git(["switch", "-c", "incoming"])).exitCode).toBe(0);
  await repo.write("docs/openapi.yaml", 'openapi: "3.1.0"\n');
  await repo.commitAll("API notes");
  expect((await repo.git(["switch", "main"])).exitCode).toBe(0);
  await repo.write("scripts/check.sh", "#!/bin/sh\nexit 0\n");
  await repo.commitAll("API helper");
  expect(
    (await repo.git(["merge", "--no-commit", "--no-ff", "incoming"])).exitCode,
  ).toBe(0);
  await repo.write("web/src/data.json", '{"value":1}\n');
  expect((await repo.git(["add", "web/src/data.json"])).exitCode).toBe(0);

  const report = await scan(repo.root);
  expect(report.outcome, JSON.stringify(report)).toBe("blocked");
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      checkId: "types",
      target: "extension",
      status: "completed",
      findings: [
        expect.objectContaining({
          rule: "typescript/TS2322",
          location: expect.objectContaining({ file: "extension/src/index.ts" }),
        }),
      ],
    }),
  );
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      checkId: "types",
      target: "e2e",
      status: "skipped",
      skipReason:
        "Workspace compiler inputs are independent of the selected changes",
    }),
  );
});

it("finds the same compiler error from a conflict resolution with narrowed and broad plans", async () => {
  const { createSeparateCompilerWorkspaces } =
    await import("../../../helpers/separate-compiler-workspaces.js");
  const repo = await createSeparateCompilerWorkspaces({
    "web/src/index.ts": 'export const value: string = "base";\n',
  });
  expect((await repo.git(["switch", "-c", "incoming"])).exitCode).toBe(0);
  await repo.write(
    "web/src/index.ts",
    'export const value: string = "incoming";\n',
  );
  await repo.write("docs/openapi.yaml", 'openapi: "3.1.0"\n');
  await repo.commitAll("incoming version");
  expect((await repo.git(["switch", "main"])).exitCode).toBe(0);
  await repo.write(
    "web/src/index.ts",
    'export const value: string = "main";\n',
  );
  await repo.write("web/src/style.css", "body { margin: 1px; }\n");
  await repo.commitAll("main version");
  expect(
    (await repo.git(["merge", "--no-commit", "--no-ff", "incoming"])).exitCode,
  ).toBe(1);
  await repo.write("web/src/index.ts", "export const value: string = 1;\n");
  expect((await repo.git(["add", "web/src/index.ts"])).exitCode).toBe(0);

  const narrow = await scan(repo.root);
  expect(narrow.outcome, JSON.stringify(narrow)).toBe("blocked");
  expect(narrow.checks).toContainEqual(
    expect.objectContaining({
      checkId: "types",
      target: "e2e",
      status: "skipped",
    }),
  );
  expect(narrow.summary.findings).toContainEqual(
    expect.objectContaining({
      rule: "typescript/TS2322",
      location: expect.objectContaining({ file: "web/src/index.ts" }),
    }),
  );

  for (const name of ["e2e", "extension"]) {
    await repo.write(
      `${name}/node_modules/fixture-package/package.json`,
      '{"name":"fixture-package","version":"1.0.0","types":"index.d.ts"}',
    );
    await repo.write(
      `${name}/node_modules/fixture-package/index.d.ts`,
      "export declare const value: number;\n",
    );
  }

  const broad = await scan(repo.root);
  expect(broad.outcome, JSON.stringify(broad)).toBe(narrow.outcome);
  expect(broad.checks).toContainEqual(
    expect.objectContaining({
      checkId: "types",
      target: "e2e",
      status: "completed",
    }),
  );
  expect(broad.summary.findings).toEqual(narrow.summary.findings);
});
