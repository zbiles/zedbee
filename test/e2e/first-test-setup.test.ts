import { expect, it } from "vitest";
import { runScan } from "../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../helpers/git-repository.js";

const PACKAGE = { type: "module", main: "src/index.ts" };
const RUNNER = { vitest: "3.0.0", eslint: "9.0.0" };

/** A repository whose change adds a test runner, a linter and a first test. */
async function repositoryWithTestSetup(folder: string) {
  const repo = await createGitRepository("zedbee-first-test-");
  const manifest = (fields: object) =>
    repo.write(
      `${folder}package.json`,
      JSON.stringify({ name: "app", ...PACKAGE, ...fields }),
    );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "thorough",
      checks: { secrets: "off", vulnerabilities: "off" },
    }),
  );
  if (folder !== "")
    await repo.write(
      "package.json",
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: RUNNER,
      }),
    );
  await manifest({});
  await repo.write(`${folder}src/index.ts`, "export const a = 1;\n");
  await repo.commitAll("baseline");
  await manifest({
    scripts: { test: "vitest run", lint: "eslint ." },
    ...(folder === "" ? { devDependencies: RUNNER } : {}),
  });
  await repo.write(
    `${folder}vitest.config.ts`,
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({});\n',
  );
  await repo.write(
    `${folder}src/index.test.ts`,
    'import { expect, test } from "vitest";\nimport { a } from "./index.js";\ntest("a", () => {\n  expect(a).toBe(1);\n});\n',
  );
  return repo;
}

/** What the two checks that look at a whole project blame on the change. */
async function blamed(root: string) {
  const report = await runScan({ repositoryRoot: root, cache: false });
  const checks = report.checks.filter(({ checkId }) =>
    ["deadCode", "dependencyArchitecture"].includes(checkId),
  );
  expect(new Set(checks.map(({ status }) => status))).toEqual(
    new Set(["completed"]),
  );
  return checks
    .flatMap((check) => check.findings)
    .filter(({ attribution }) => attribution.staged)
    .map(({ rule, location }) => `${rule} ${location?.file}`);
}

it.each([
  ["one package", ""],
  ["a package whose root declares the tools", "packages/app/"],
])("accepts a first test setup in %s", async (_name, folder) => {
  const repo = await repositoryWithTestSetup(folder);
  await repo.git(["add", "--all"]);
  expect(await blamed(repo.root)).toEqual([]);
});

it("still reports what a test setup leaves unused or undeclared", async () => {
  const repo = await repositoryWithTestSetup("");
  await repo.write("test/helper.ts", "export const helper = 1;\n");
  await repo.write(
    "eslint.config.js",
    'import js from "@eslint/js";\nexport default [js.configs.recommended];\n',
  );
  await repo.git(["add", "--all"]);
  expect((await blamed(repo.root)).sort()).toEqual([
    "files test/helper.ts",
    "unlisted eslint.config.js",
  ]);
});
