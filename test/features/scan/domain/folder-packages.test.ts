import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

it("finds dead code when only folders have a package.json", async () => {
  const repo = await createGitRepository("zedbee-folder-packages-");
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "deadCode" ? "error" : "off"]),
      ),
    }),
  );
  for (const name of ["web", "extension"]) {
    await repo.write(
      `${name}/package.json`,
      JSON.stringify({ name, type: "module", main: "src/index.ts" }),
    );
    await repo.write(
      `${name}/src/index.ts`,
      `export const name = "${name}";\n`,
    );
  }
  // Nothing owns this one, so no workspace reports it.
  await repo.write("scripts/build.js", "export const unused = 1;\n");
  await repo.commitAll("baseline");
  await repo.write("web/src/extra.ts", "export const extra = 1;\n");
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    const report = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor,
    });
    expect(report.checks.every(({ status }) => status === "completed")).toBe(
      true,
    );
    expect(
      report.summary.findings.map(({ rule, location }) => [
        rule,
        location?.file,
      ]),
    ).toEqual([["files", "web/src/extra.ts"]]);
  } finally {
    await executor.close();
  }
});
