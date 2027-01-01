import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const LIMIT = { severity: "error", max: 3, blockWorsening: true };

const source = (name: string, branches: number) =>
  [
    `export function ${name}(value) {`,
    ...Array.from(
      { length: branches },
      (_, index) => `  if (value === ${index}) return "${index}";`,
    ),
    '  return "";',
    "}\n",
  ].join("\n");

it.each([
  ["follows an old function renamed with its file", 6, "pass"],
  ["still blocks one that also got worse", 7, "blocked"],
])("%s", async (_name, branches, outcome) => {
  const repo = await createGitRepository("zedbee-renamed-complexity-");
  await repo.write("package.json", '{"name":"app","type":"module"}\n');
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "cyclomaticComplexity" || id === "readabilityComplexity"
            ? LIMIT
            : "off",
        ]),
      ),
    }),
  );
  await repo.write("src/card.js", source("card", 6));
  await repo.commitAll("baseline");
  await repo.git(["mv", "src/card.js", "src/profile.js"]);
  await repo.write("src/profile.js", source("profile", branches));
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    const report = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor,
    });
    expect(report.outcome).toBe(outcome);
  } finally {
    await executor.close();
  }
});
