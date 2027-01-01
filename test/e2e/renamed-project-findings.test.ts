import { expect, it } from "vitest";
import { runScan } from "../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../helpers/git-repository.js";

async function repositoryWithOldProblems() {
  const repo = await createGitRepository("zedbee-renames-");
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "thorough",
      checks: { secrets: "off", vulnerabilities: "off" },
    }),
  );
  await repo.write(
    "package.json",
    JSON.stringify({ name: "app", type: "module", main: "src/index.ts" }),
  );
  await repo.write(
    "src/index.ts",
    'import { a } from "./a.js";\nconsole.log(a);\n',
  );
  await repo.write(
    "src/a.ts",
    'import { b } from "./b.js";\nexport const a = 1;\nexport const unused = 2;\nexport const readB = () => b;\n',
  );
  await repo.write(
    "src/b.ts",
    'import { a } from "./a.js";\nexport const b = 1;\nexport const readA = () => a;\n',
  );
  await repo.write("src/orphan.ts", "export const orphan = 1;\n");
  await repo.commitAll("baseline");
  await repo.git(["mv", "src/a.ts", "src/z.ts"]);
  await repo.git(["mv", "src/orphan.ts", "src/lonely.ts"]);
  for (const path of ["src/index.ts", "src/b.ts"])
    await repo.write(path, (await repo.read(path)).replace("./a.js", "./z.js"));
  return repo;
}

/** What the two checks that look at a whole project blame on the change. */
async function blamed(root: string) {
  const report = await runScan({ repositoryRoot: root, cache: false });
  const checks = report.checks.filter(({ checkId }) =>
    ["deadCode", "dependencyArchitecture"].includes(checkId),
  );
  expect(checks.map(({ status }) => status)).toEqual([
    "completed",
    "completed",
  ]);
  return checks
    .flatMap((check) => check.findings)
    .filter(({ attribution }) => attribution.staged)
    .map(({ rule, location }) => `${rule} ${location?.file}`);
}

it("does not blame a rename for the problems a file already had", async () => {
  const repo = await repositoryWithOldProblems();
  await repo.git(["add", "--all"]);
  expect(await blamed(repo.root)).toEqual([]);
});

it("still blocks a problem added to a renamed file", async () => {
  const repo = await repositoryWithOldProblems();
  await repo.write(
    "src/z.ts",
    `${await repo.read("src/z.ts")}export const added = 3;\n`,
  );
  await repo.git(["add", "--all"]);
  expect(await blamed(repo.root)).toEqual(["exports src/z.ts"]);
});
