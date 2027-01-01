import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const STEPS = [
  "  const out = [];",
  "  for (const row of rows) {",
  "    const clean = tidy(row);",
  "    if (clean.length === 0) continue;",
  '    const parts = clean.split(",");',
  '    const tail = parts.slice(1).join("-");',
  '    out.push(parts[0].toUpperCase() + ":" + tail.toLowerCase());',
  "  }",
  "  return out;",
];
const copy = (name: string, steps: readonly string[] = STEPS) =>
  [`export function ${name}(rows) {`, ...steps, "}\n"].join("\n");
const rename = (steps: readonly string[]) =>
  steps.map((step) => step.replace("tidy(", "normalize("));
const LONGER = STEPS.toSpliced(-1, 0, "  out.sort();", "  out.reverse();");

it.each([
  ["a rename in both copies", { one: rename(STEPS), two: rename(STEPS) }, []],
  [
    "a line removed from both",
    { one: STEPS.toSpliced(3, 1), two: STEPS.toSpliced(3, 1) },
    [],
  ],
  ["new indentation", { one: STEPS.map((step) => `  ${step}`) }, []],
  ["a longer copy in both", { one: LONGER, two: LONGER }, ["one", "two"]],
  ["a third copy", { three: STEPS }, ["three"]],
  [
    "a third copy and a rename",
    { one: rename(STEPS), two: rename(STEPS), three: rename(STEPS) },
    ["three"],
  ],
])("blames duplicates after %s", async (_name, after, blamed) => {
  const repo = await createGitRepository("zedbee-edited-duplicates-");
  await repo.write("package.json", '{"name":"app","type":"module"}\n');
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "duplication" ? "error" : "off"]),
      ),
    }),
  );
  await repo.write("one.js", copy("one"));
  await repo.write("two.js", copy("two"));
  await repo.commitAll("baseline");
  for (const [name, steps] of Object.entries(after))
    await repo.write(`${name}.js`, copy(name, steps));
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    const { summary } = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor,
    });
    const files = summary.findings
      .filter(({ attribution }) => attribution.staged)
      .map(({ location }) => location?.file);
    expect(files).toEqual(blamed.map((name) => `${name}.js`));
  } finally {
    await executor.close();
  }
});
