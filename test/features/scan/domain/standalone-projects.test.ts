import { expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

async function scanDocs(files: Readonly<Record<string, string>>) {
  const repo = await createGitRepository("zedbee-standalone-project-");
  const base = {
    ".zedbeerc.jsonc":
      '{"schemaVersion":2,"profile":"recommended","checks":{"dependencyArchitecture":"error"}}',
    "package.json":
      '{"name":"root","private":true,"workspaces":["packages/*"]}',
    "packages/a/package.json": '{"name":"a"}',
    "docs/package.json": '{"name":"docs","dependencies":{"is-number":"7.0.0"}}',
    "docs/src/index.js": "export const a = 1;\n",
    ...files,
  };
  for (const [path, text] of Object.entries(base)) await repo.write(path, text);
  await repo.commitAll("baseline");
  await repo.write(
    "docs/src/index.js",
    'import isNumber from "is-number";\n\nexport const a = isNumber(1);\n',
  );
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    return await runScan({ repositoryRoot: repo.root, cache: false, executor });
  } finally {
    await executor.close();
  }
}

it("uses the package.json of a project installed on its own beside workspaces", async () => {
  const report = await scanDocs({
    "docs/package-lock.json":
      '{"name":"docs","lockfileVersion":3,"packages":{"":{"name":"docs"}}}',
  });
  expect(report.summary.incomplete, JSON.stringify(report)).toBe(0);
  expect(report.summary.findings).toEqual([]);
});

it("counts a folder without a lockfile as part of the root project", async () => {
  const report = await scanDocs({});
  expect(JSON.stringify(report.summary.findings)).toContain(
    "docs/src/index.js",
  );
});
