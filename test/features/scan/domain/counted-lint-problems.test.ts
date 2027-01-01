import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const RULES = {
  "no-shadow": "error",
  "max-params": ["error", { max: 3 }],
  "max-lines-per-function": ["error", { max: 3 }],
};
const code = (parameters: string, lines: readonly string[]) =>
  [
    "const name = 1;",
    `export function f(${parameters}) {`,
    ...lines.map((line) => `  ${line}`),
    "  return ((name) => name)(a);",
    "}",
    "export default name;\n",
  ].join("\n");
const OLD = code("a, b, c, d, e", ["b();", "c();", "d();", "e();"]);

it.each([
  ["a line added above them", `// Note.\n${OLD}`, []],
  ["a shorter function", code("a, b, c, d, e", ["b();", "c();", "d(e);"]), []],
  ["fewer parameters", code("a, b, c, d", ["b();", "c();", "d();"]), []],
  [
    "a longer function",
    code("a, b, c, d, e", ["b();", "c();", "d();", "e();", "a();"]),
    ["max-lines-per-function"],
  ],
  [
    "more parameters",
    code("a, b, c, d, e, g", ["b();", "c();", "d(g);", "e();"]),
    ["max-params"],
  ],
])("compares old lint problems with %s", async (_name, after, blamed) => {
  const repo = await createGitRepository("zedbee-counted-lint-");
  await repo.write("package.json", '{"name":"app","type":"module"}\n');
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "lint" ? { severity: "error", rules: RULES } : "off",
        ]),
      ),
    }),
  );
  await repo.write("value.js", OLD);
  await repo.commitAll("baseline");
  await repo.write("value.js", after);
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
        .map(({ rule }) => rule),
    ).toEqual(blamed);
    expect(outcome).toBe(blamed.length === 0 ? "pass" : "blocked");
  } finally {
    await executor.close();
  }
});
