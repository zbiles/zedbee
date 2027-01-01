import { expect, it } from "vitest";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createManagedKnipConfig } from "../../../../src/features/dead-code/domain/managed-config.js";

async function rootConfig(
  files: readonly (readonly [path: string, source: string])[],
  manifest: Record<string, unknown> = {},
) {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "app", ...manifest });
  for (const [path, source] of files) await fixture.write(path, source);
  const inspection = await inspectRepository(fixture.root);
  const config = await createManagedKnipConfig(
    inspection.snapshotRoot,
    inspection,
  );
  return config.workspaces["."]!;
}

it("counts the files that tools load by name as used", async () => {
  const names = [
    ".eslintrc.cjs",
    "eslint.config.js",
    "jest.setup.ts",
    "src/a.spec.tsx",
    "src/a.test.ts",
    "vite.config.ts",
    "vitest.config.mts",
  ];
  const ordinary = [
    "setup.ts",
    "src/app.config.ts",
    "src/latest.ts",
    "src/test.ts",
  ];
  const { entry } = await rootConfig(
    [...names, ...ordinary].map((path) => [path, "export default {};"]),
  );
  expect(entry).toEqual(names);
});

it("tells tests from helpers in a test folder by their exports", async () => {
  const { entry } = await rootConfig([
    ["test/runs.js", "import test from 'node:test'; test('a', () => {});"],
    ["src/__tests__/runs.ts", "test('exports nothing', () => {});"],
    ["test/helper.ts", "export const helper = 1;"],
    ["test/helper.cjs", "module.exports = { helper: 1 };"],
    ["test/named.cjs", "exports.helper = 1;"],
  ]);
  expect(entry).toEqual(["src/__tests__/runs.ts", "test/runs.js"]);
});

it("leaves the choice of a Vite configuration to the Vite rules", async () => {
  const { entry } = await rootConfig(
    [
      ["vite.config.js", "export default {};"],
      ["vite.config.ts", "export default {};"],
    ],
    { devDependencies: { vite: "7.0.0" } },
  );
  expect(entry).toEqual(["vite.config.js"]);
});

it("counts declared packages that a script runs as used", async () => {
  const { ignoreDependencies } = await rootConfig([], {
    scripts: {
      check: "NODE_ENV=test eslint . && npx @biomejs/biome check",
      e2e: "playwright test; node_modules/.bin/tsx run.ts",
    },
    "lint-staged": { "*.ts": ["prettier --write"] },
    dependencies: { express: "5" },
    devDependencies: {
      "@biomejs/biome": "2",
      "@playwright/test": "1",
      "@types/eslint": "9",
      eslint: "9",
      "eslint-plugin-unused": "1",
      prettier: "3",
      tsx: "4",
    },
  });
  expect([...ignoreDependencies].sort()).toEqual([
    "@biomejs/biome",
    "@playwright/test",
    "eslint",
    "prettier",
    "tsx",
  ]);
});

it("roots the sources of published files that are built, not committed", async () => {
  const sources = ["src/cli.ts", "src/index.ts", "src/utils.ts"];
  const { entry } = await rootConfig(
    [...sources, "src/orphan.ts"].map((path) => [path, "export {};"]),
    {
      main: "./dist/index.js",
      bin: { app: "./dist/cli.js" },
      exports: { "./utils": "./dist/utils.js", "./gone": "./dist/gone.js" },
    },
  );
  expect(entry).toEqual(sources);
});
