import { expect, it } from "vitest";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

function pointer(size: number): string {
  return `version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize ${size}\n`;
}

it("names every unreadable file in a merge and still checks the rest", async () => {
  const repo = await createGitRepository("zedbee-merge-unreadable-");
  await repo.write(".zedbeerc.jsonc", JSON.stringify({ schemaVersion: 2 }));
  await repo.write("package.json", '{"name":"fixture"}\n');
  await repo.commitAll("base");
  await repo.git(["checkout", "-b", "feature"]);
  await repo.write("feature.txt", "feature\n");
  await repo.commitAll("feature");
  await repo.git(["checkout", "main"]);
  await repo.write("main.txt", "main\n");
  await repo.commitAll("main");
  await repo.git(["merge", "--no-commit", "--no-ff", "feature"]);
  await repo.write("first.png", pointer(1));
  await repo.write("second.png", pointer(2));
  await repo.write("bad.js", "export const   bad=1\n");
  await repo.git(["add", "--all"]);

  const report = await runScan({
    repositoryRoot: repo.root,
    merge: "required",
    cache: false,
  });

  expect(report.outcome).toBe("incomplete");
  expect(report.checks.flatMap(({ error }) => error?.path ?? [])).toEqual([
    "first.png",
    "second.png",
  ]);
  expect(report.summary.findings.map(({ rule }) => rule)).toContain("prettier");
});
