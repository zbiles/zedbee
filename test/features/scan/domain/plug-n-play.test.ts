import { expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

it.each([
  [".pnp.cjs", "Yarn Plug'n'Play"],
  [".gitkeep", "Restore dependencies in this checkout"],
])("explains a missing package beside %s", async (file, remediation) => {
  const repo = await createGitRepository("zedbee-plug-n-play-");
  const source = 'import isNumber from "is-number";\n\nexport const a = ';
  for (const [path, text] of Object.entries({
    ".zedbeerc.jsonc": '{"schemaVersion":2,"profile":"recommended"}',
    "package.json": '{"name":"app","workspaces":["packages/*"]}',
    "packages/a/package.json":
      '{"name":"a","dependencies":{"is-number":"7.0.0"}}',
    "packages/a/tsconfig.json":
      '{"compilerOptions":{"strict":true,"module":"NodeNext"},"include":["src"]}',
    "packages/a/src/index.ts": `${source}isNumber(1);\n`,
    [file]: "",
  }))
    await repo.write(path, text);
  await repo.commitAll("baseline");
  await repo.write("packages/a/src/index.ts", `${source}isNumber(2);\n`);
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    const report = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor,
    });
    const types = report.checks.find(({ checkId }) => checkId === "types");
    expect(types?.error?.code).toBe("COMPARISON_INSTALLATION_UNAVAILABLE");
    expect(types?.error?.remediation).toContain(remediation);
  } finally {
    await executor.close();
  }
});
