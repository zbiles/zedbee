import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const WHOLE_PROJECT = ["deadCode", "dependencyArchitecture"] as const;
const TSCONFIG = JSON.stringify({
  compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
  include: ["src"],
});

async function scanRepair(
  path: string,
  broken: string,
  repaired: string,
  extra: Readonly<Record<string, string>> = {},
) {
  const repo = await createGitRepository("zedbee-repairing-commit-");
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          WHOLE_PROJECT.some((check) => check === id) ? "error" : "off",
        ]),
      ),
    }),
  );
  await repo.write("package.json", '{"name":"app","main":"src/index.ts"}');
  await repo.write("tsconfig.json", TSCONFIG);
  await repo.write("src/index.ts", "export const main = 1;\n");
  for (const [file, text] of Object.entries(extra))
    await repo.write(file, text);
  await repo.write(path, broken);
  await repo.commitAll("broken");
  await repo.write(path, repaired);
  await repo.git(["add", "."]);
  const executor = createLocalAnalyzerExecutor();
  try {
    return await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor,
    });
  } finally {
    await executor.close();
  }
}

it.each([
  ["tsconfig.json", '{ "compilerOptions": {', TSCONFIG],
  ["tsconfig.json", '{"extends":"./none.json"}', TSCONFIG],
  [
    "src/index.ts",
    'import x from "../../outside.js"; export const main = x;\n',
    "export const main = 1;\n",
  ],
])("lets a commit repair %s from %s", async (path, broken, repaired) => {
  const report = await scanRepair(path, broken, repaired);
  expect(
    report.checks.map(({ checkId, status }) => [checkId, status]),
    JSON.stringify(report),
  ).toEqual(WHOLE_PROJECT.map((id) => [id, "completed"]));
  expect(report.summary.findings).toEqual([]);
});

const MANIFEST = '{"name":"app","main":"src/index.ts"}';

it.each([
  ["package.json", '{"name":"app",', MANIFEST],
  ["package.json", '{"name":"app","dependencies":[]}', MANIFEST],
  ["web/package.json", '{"name":"web",', '{"name":"web"}'],
  ["pnpm-workspace.yaml", "packages: [", 'packages: ["web"]\n'],
])("lets a commit repair %s from %s", async (path, broken, repaired) => {
  const report = await scanRepair(path, broken, repaired);
  expect(report.summary.incomplete, JSON.stringify(report)).toBe(0);
  expect(report.summary.findings).toEqual([]);
});

it.each([
  ["package.json", '{"name":"app",', "This file is not valid JSON."],
  [
    "web/package.json",
    '{"name":5}',
    "This file has a field with the wrong kind of value.",
  ],
  ["pnpm-workspace.yaml", "packages: [", "This file is not valid YAML."],
])("names a staged %s that is broken", async (path, broken, problem) => {
  // A nested package.json that was already broken counts as a template.
  const before = path.includes("/") ? [MANIFEST] : [MANIFEST, broken];
  for (const old of before) {
    const report = await scanRepair(path, old, `${broken} `);
    const text = JSON.stringify(report);
    expect(text).toContain("TARGET_INSPECTION_FAILED");
    expect(text).toContain(problem);
    expect(text).toContain(`"path":"${path}"`);
    expect(text).toContain("Correct this file, stage it, then retry.");
  }
});

const OUTSIDE = 'import x from "../../outside.js"; export const main = x;\n';

it.each([
  ["src/index.ts", OUTSIDE, "IMPORT_OUTSIDE_REPOSITORY"],
  [
    "src/index.ts",
    'import x from "file:///etc/x.js"; export const main = x;\n',
    "IMPORT_OUTSIDE_REPOSITORY",
  ],
  ["tsconfig.json", '{ "compilerOptions": {', "TYPESCRIPT_CONFIG_INVALID"],
  ["tsconfig.json", '{"extends":"./none.json"}', "TYPESCRIPT_CONFIG_TS5083"],
])("names %s when it is staged as %s", async (path, broken, code) => {
  const report = await scanRepair(path, "{}\n", broken);
  expect(
    report.checks.map(({ checkId, error }) => [
      checkId,
      error?.code,
      error?.path,
      error?.snapshot,
    ]),
  ).toEqual(WHOLE_PROJECT.map((id) => [id, code, path, "staged"]));
});

it("stays incomplete when it cannot tell whether a problem is new", async () => {
  const report = await scanRepair(
    "src/index.ts",
    'import x from "../../outside.js"; export const main = x;\n',
    "export const main = 1;\n",
    { "src/unused.ts": "export const unused = 1;\n" },
  );
  expect(report.checks[0]?.error).toMatchObject({
    code: "IMPORT_OUTSIDE_REPOSITORY",
    path: "src/index.ts",
    snapshot: "last-commit",
  });
  expect(report.checks.map(({ checkId, status }) => [checkId, status])).toEqual(
    [
      ["deadCode", "incomplete"],
      ["dependencyArchitecture", "completed"],
    ],
  );
});
