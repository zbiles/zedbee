import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const OLD = [
  "export const a = 1;",
  "export const b = 2;",
  "export interface C {}",
  "const d = 4;",
  "export { d, d as e };\n",
].join("\n");

it.each([
  ["its old exports", "src/util.ts", OLD, []],
  ["old exports below a new line", "src/util.ts", `// Note.\n${OLD}`, []],
  ["its old exports once renamed", "src/helpers.ts", OLD, []],
  [
    "an export the same change adds",
    "src/util.ts",
    `${OLD}export const fresh = 5;\n`,
    ["exports src/util.ts:6"],
  ],
  [
    "one added to a renamed file",
    "src/helpers.ts",
    `${OLD}export const fresh = 5;\n`,
    ["exports src/helpers.ts:6"],
  ],
])(
  "the first use of an unused file: %s",
  async (_name, file, source, blamed) => {
    const repo = await createGitRepository("zedbee-unused-file-");
    await repo.write(
      "package.json",
      '{"name":"app","type":"module","main":"src/index.ts"}\n',
    );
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
    await repo.write("src/index.ts", "export const main = 1;\n");
    await repo.write("src/util.ts", OLD);
    await repo.commitAll("baseline");
    if (file !== "src/util.ts") await repo.git(["mv", "src/util.ts", file]);
    await repo.write(file, source);
    const name = file.slice("src/".length, -".ts".length);
    await repo.write(
      "src/index.ts",
      `import { a } from "./${name}.js";\nexport const main = a;\n`,
    );
    await repo.git(["add", "."]);
    const executor = createLocalAnalyzerExecutor();
    try {
      const { summary, outcome } = await runScan({
        repositoryRoot: repo.root,
        cache: false,
        executor,
      });
      expect(
        summary.findings
          .filter(({ attribution }) => attribution.staged)
          .map(
            ({ rule, location }) =>
              `${rule} ${location?.file}:${location?.startLine}`,
          ),
      ).toEqual(blamed);
      expect(outcome).toBe(blamed.length === 0 ? "pass" : "blocked");
    } finally {
      await executor.close();
    }
  },
);
