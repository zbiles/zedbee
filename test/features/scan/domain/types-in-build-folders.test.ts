import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

async function scanChange(
  before: Record<string, string>,
  after: Record<string, string>,
) {
  const repository = await createGitRepository("zedbee-type-folders-");
  const files = {
    ".zedbeerc.jsonc": JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "types" ? "error" : "off"]),
      ),
    }),
    "package.json": '{"name":"fixture","private":true,"type":"module"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "nodenext",
        types: [],
        noEmit: true,
      },
      include: ["src"],
    }),
    "src/other.ts": "export const other = 1;\n",
    ...before,
  };
  for (const [path, source] of Object.entries(files))
    await repository.write(path, source);
  await repository.git(["add", "--all", "--force"]);
  await repository.git(["commit", "--quiet", "--message", "base"]);
  for (const [path, source] of Object.entries(after))
    await repository.write(path, source);
  await repository.git(["add", "--all", "--force"]);
  const report = await runScan({
    repositoryRoot: repository.root,
    cache: false,
  });
  return {
    outcome: report.outcome,
    findings: report.summary.findings.map(({ rule, location }) => [
      rule,
      location?.file,
    ]),
  };
}

const helper = (type: string) =>
  `export function size(value: ${type}) {\n  return value;\n}\n`;
const user = (folder: string) =>
  `import { size } from "./${folder}/size.js";\n\nexport const result = size(1);\n`;

it.each(["build", "dist", "vendor", "generated", "out", "coverage"])(
  "follows imports into committed %s folders",
  async (folder) => {
    const path = `src/${folder}/size.ts`;
    expect(
      await scanChange(
        { [path]: helper("number") },
        { "src/user.ts": user(folder) },
      ),
    ).toEqual({ outcome: "pass", findings: [] });
    expect(
      await scanChange(
        { [path]: helper("number"), "src/user.ts": user(folder) },
        { [path]: helper("string") },
      ),
    ).toEqual({
      outcome: "blocked",
      findings: [["typescript/TS2345", "src/user.ts"]],
    });
  },
);

it("reads global types from a generated folder", async () => {
  expect(
    await scanChange(
      { "src/generated/globals.d.ts": "declare const VERSION: string;\n" },
      { "src/user.ts": "export const version: string = VERSION;\n" },
    ),
  ).toEqual({ outcome: "pass", findings: [] });
});

it("does not report errors inside a generated folder", async () => {
  expect(
    await scanChange(
      {},
      {
        "src/generated/broken.ts": 'export const broken: number = "text";\n',
        "src/user.ts":
          'import { broken } from "./generated/broken.js";\n\nexport const copy = broken;\n',
      },
    ),
  ).toEqual({ outcome: "pass", findings: [] });
});

it("reads built scripts when the project checks JavaScript", async () => {
  const config = (allowJs: boolean) => ({
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "nodenext",
        types: [],
        noEmit: true,
        allowJs,
      },
      include: ["src/*.ts"],
    }),
    "src/dist/size.js": "export const size = 1;\n",
  });
  const change = {
    "src/user.ts":
      'import { size } from "./dist/size.js";\n\nexport const text: string = size;\n',
  };
  expect(await scanChange(config(true), change)).toEqual({
    outcome: "blocked",
    findings: [["typescript/TS2322", "src/user.ts"]],
  });
  expect(await scanChange(config(false), change)).toEqual({
    outcome: "blocked",
    findings: [["typescript/TS7016", "src/user.ts"]],
  });
});
