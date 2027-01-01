import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const CHECKS = ["deadCode", "dependencyArchitecture"];

async function scanEntry(
  entry: string,
  extra: Record<string, string> = {},
  edits: Record<string, string> = {},
) {
  const repository = await createGitRepository("zedbee-import-folders-");
  const files = {
    ".zedbeerc.jsonc": JSON.stringify({
      schemaVersion: 2,
      profile: "thorough",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, CHECKS.includes(id) ? "error" : "off"]),
      ),
    }),
    "package.json":
      '{"name":"fixture","private":true,"type":"module","main":"src/index.ts"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        types: [],
        noEmit: true,
        paths: { "@made/*": ["./src/generated/*", "./src/dist/*"] },
      },
      include: ["src"],
    }),
    "src/index.ts": "export const start = 1;\n",
    // Problems inside this file are not reported.
    "src/generated/client.ts":
      'import missing from "./missing";\n\nexport const client = missing;\nexport const unused = 1;\n',
    "src/dist/client.ts": "export const client = 1;\n",
    "src/dist/folder/package.json": '{"main":"./entry.ts"}',
    "src/dist/folder/entry.ts": "export const client = 1;\n",
    ...extra,
  };
  for (const [path, source] of Object.entries(files))
    await repository.write(path, source);
  await repository.git(["add", "--all", "--force"]);
  await repository.git(["commit", "--quiet", "--message", "base"]);
  for (const [path, source] of Object.entries({
    "src/index.ts": entry,
    ...edits,
  }))
    await repository.write(path, source);
  await repository.git(["add", "--all"]);
  const report = await runScan({
    repositoryRoot: repository.root,
    cache: false,
  });
  return {
    checks: report.checks.map(({ checkId, status }) => [checkId, status]),
    findings: report.summary.findings.map(({ rule, location }) => [
      rule,
      location?.file,
    ]),
  };
}

const completed = CHECKS.map((id) => [id, "completed"]);

it.each([
  "@made/client",
  "./generated/client",
  "./dist/client",
  "./dist/folder",
])("resolves an import of %s", async (specifier) => {
  expect(
    await scanEntry(
      `import { client } from "${specifier}";\n\nexport const start = client;\n`,
    ),
  ).toEqual({ checks: completed, findings: [] });
});

it("still reports an import those folders do not have", async () => {
  expect(
    await scanEntry(
      'import { client } from "@made/absent";\n\nexport const start = client;\n',
    ),
  ).toEqual({
    checks: completed,
    findings: [
      ["unresolved", "src/index.ts"],
      ["no-unresolved", "src/index.ts"],
    ],
  });
});

it("counts what a generated file uses, and nothing more", async () => {
  const { checks, findings } = await scanEntry(
    'import { routes } from "./generated/routes";\n\nexport const start = routes;\n',
    {
      "src/generated/routes.ts": 'export { routes } from "./pages";\n',
      "src/generated/pages.ts":
        'import { home } from "../home";\n\nexport const routes = [home];\n',
      "src/generated/never-imported.ts": 'import "../orphan";\n',
      "src/home.ts": "// Home.\n",
      "src/orphan.ts": "export const orphan = 1;\n",
    },
    {
      "src/home.ts": "export const home = 1;\nexport const unusedHome = 2;\n",
    },
  );
  expect(checks).toEqual(completed);
  // Only `unusedHome`: one more would mean `home` was missed.
  expect(findings).toEqual([["exports", "src/home.ts"]]);
});

it("finishes when a built bundle is too large to read", async () => {
  const { checks, findings } = await scanEntry(
    'import { big } from "./dist/big";\n\nexport const start = big;\n',
    {
      "src/dist/big.ts": `export const big = 1;\n//${"x".repeat(8 * 1024 * 1024)}\n`,
    },
  );
  expect(checks[0]).toEqual(["deadCode", "completed"]);
  expect(findings).toEqual([]);
});
