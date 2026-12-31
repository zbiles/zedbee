import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

async function scanChange(
  before: Record<string, string>,
  after: Record<string, string>,
) {
  const repository = await createGitRepository("zedbee-config-defaults-");
  const files = {
    ".zedbeerc.jsonc": JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "types" ? { severity: "error" } : "off",
        ]),
      ),
    }),
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
    }),
    "src/a.ts": "export const a = 1;\n",
    ...before,
  };
  for (const [path, source] of Object.entries(files))
    await repository.write(path, source);
  await repository.commitAll("base");
  for (const [path, source] of Object.entries(after))
    await repository.write(path, source);
  await repository.git(["add", "--all"]);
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

const config = (compilerOptions: object) => ({
  "tsconfig.json": JSON.stringify({
    compilerOptions: { types: [], ...compilerOptions },
    include: ["src"],
  }),
});

it("uses TypeScript's own module defaults", async () => {
  expect(
    await scanChange(config({}), {
      "src/b.ts": 'import { a } from "./a";\nexport const b = a;\n',
    }),
  ).toEqual({ outcome: "pass", findings: [] });
});

it("allows a new module setting that leaves resolution to TypeScript", async () => {
  expect(
    await scanChange(
      config({ module: "nodenext" }),
      config({ module: "esnext" }),
    ),
  ).toEqual({ outcome: "pass", findings: [] });
});

it("checks the project's own declaration files", async () => {
  const broken = { "src/types.d.ts": "declare const value: Missing;\n" };
  expect(await scanChange(config({}), broken)).toEqual({
    outcome: "blocked",
    findings: [["typescript/TS2304", "src/types.d.ts"]],
  });
  expect(await scanChange(config({ skipLibCheck: true }), broken)).toEqual({
    outcome: "pass",
    findings: [],
  });
});
