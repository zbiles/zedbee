import { expect, it, onTestFinished } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const ALLOW = "// secretlint-disable-next-line\n";
const secret = (name: string) =>
  `export const ${name} = "${`ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`}";\n`;

it.each([
  ["a comment that allowed one is removed", ALLOW, "", 1],
  ["another line of the file changes", "", "// Note.\n", 0],
])("counts new secrets when %s", async (_name, before, after, count) => {
  const executor = createLocalAnalyzerExecutor();
  onTestFinished(() => executor.close());
  const repo = await createGitRepository("zedbee-uncovered-secrets-");
  await repo.write("package.json", '{"name":"app","type":"module"}\n');
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "secrets" ? "error" : "off"]),
      ),
    }),
  );
  await repo.write("src/value.ts", before + secret("token"));
  await repo.commitAll("baseline");
  await repo.write("src/value.ts", after + secret("token"));
  await repo.git(["add", "."]);
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    executor,
  });
  expect(report.summary.failed).toBe(count);
  expect(report.outcome).toBe(count === 0 ? "pass" : "blocked");
});
