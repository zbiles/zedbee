import { expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const TEMPLATE = '{ "name": "{{name}}", {{#if x}}"private": true{{/if}} }';

async function scanWith(files: Readonly<Record<string, string>>) {
  const repo = await createGitRepository("zedbee-template-manifest-");
  await repo.write(
    ".zedbeerc.jsonc",
    '{"schemaVersion":2,"profile":"recommended","checks":{"lint":"error"}}',
  );
  for (const [path, text] of Object.entries(files))
    await repo.write(path, text);
  await repo.write("src/index.js", "export const a = 1;\n");
  await repo.commitAll("baseline");
  await repo.write("src/index.js", "export const a = 2;\n");
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    return await runScan({ repositoryRoot: repo.root, cache: false, executor });
  } finally {
    await executor.close();
  }
}

it("ignores a template package.json that is not valid JSON", async () => {
  const report = await scanWith({
    "package.json": '{"name":"app"}',
    "templates/app/package.json": TEMPLATE,
  });
  expect(report.checks.length).toBeGreaterThan(0);
  expect(report.checks.every(({ status }) => status !== "incomplete")).toBe(
    true,
  );
});

it.each([
  ["a listed workspace", '{"workspaces":["templates/*"]}'],
  ["the only project", undefined],
])("still stops when the broken package.json is %s", async (_, root) => {
  const report = await scanWith({
    ...(root === undefined ? {} : { "package.json": root }),
    "templates/app/package.json": TEMPLATE,
  });
  expect(report.outcome).toBe("incomplete");
  expect(JSON.stringify(report)).toContain("templates/app/package.json");
});
