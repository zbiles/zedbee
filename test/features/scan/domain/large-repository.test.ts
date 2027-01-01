import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const PACKAGES = 40;

const nameOf = (index: number) => `packages/p${index}`;

/** Package 1 and 2 import package 0, 3 and 4 import 1, and so on. */
const importOf = (index: number) =>
  index === 0
    ? "export const value: number = 0;\n"
    : `import { value as parent } from "p${(index - 1) >> 1}";\nexport const value: number = parent + 1;\n`;

async function largeRepository(
  check: "lint" | "types",
  source = (index: number) => `export const value = ${index};\n`,
) {
  const repository = await createGitRepository("zedbee-large-repository-");
  const json = (path: string, value: unknown) =>
    repository.write(path, JSON.stringify(value));
  await json("package.json", { private: true, workspaces: ["packages/*"] });
  await json(".zedbeerc.jsonc", {
    schemaVersion: 2,
    profile: "recommended",
    checks: Object.fromEntries(
      CHECK_IDS.map((id) => [id, id === check ? "error" : "off"]),
    ),
  });
  await json("tsconfig.base.json", {
    compilerOptions: {
      strict: true,
      noEmit: true,
      module: "esnext",
      moduleResolution: "bundler",
      types: [],
    },
  });
  for (let index = 0; index < PACKAGES; index++) {
    const folder = nameOf(index);
    await json(`${folder}/package.json`, {
      name: `p${index}`,
      types: "src/index.ts",
    });
    for (const name of ["tsconfig.json", "tsconfig.build.json"])
      await json(`${folder}/${name}`, {
        extends: "../../tsconfig.base.json",
        include: ["src"],
      });
    await repository.write(`${folder}/src/index.ts`, source(index));
    await mkdir(join(repository.root, "node_modules"), { recursive: true });
    await symlink(
      join("..", folder),
      join(repository.root, `node_modules/p${index}`),
    );
  }
  await repository.write(".gitignore", "node_modules\n");
  await repository.commitAll("base");
  return repository;
}

async function checkedPackages(
  root: string,
  expected = "pass",
): Promise<readonly (string | undefined)[]> {
  const { checks, outcome } = await runScan({
    repositoryRoot: root,
    cache: false,
    sourceExcerpts: "exclude",
  });
  expect(outcome, JSON.stringify(checks)).toBe(expected);
  return checks
    .filter(({ status }) => status === "completed")
    .map(({ target }) => target);
}

it("lints only the changed package of a large repository", async () => {
  const repository = await largeRepository("lint");
  await repository.write("packages/p7/src/index.ts", "export const value = 8;");
  await repository.git(["add", "--all"]);
  expect(await checkedPackages(repository.root)).toEqual(["packages/p7"]);
});

it("lints every package when their shared configuration changes", async () => {
  const repository = await largeRepository("lint");
  await repository.write(
    "tsconfig.base.json",
    '{"compilerOptions":{"strict":true,"noEmit":true,"types":[]}}',
  );
  await repository.write("packages/p7/src/index.ts", "export const value = 8;");
  await repository.git(["add", "--all"]);
  expect(await checkedPackages(repository.root)).toHaveLength(PACKAGES);
});

it("type checks only the packages whose imports lead to the change", async () => {
  const repository = await largeRepository("types", importOf);
  await repository.write(
    "packages/p7/src/index.ts",
    `${importOf(7)}export const added = 1;\n`,
  );
  await repository.git(["add", "--all"]);
  // 15 and 16 import 7. 31 to 34 import those.
  const expected = [7, 15, 16, 31, 32, 33, 34].map(nameOf);
  expect(new Set(await checkedPackages(repository.root))).toEqual(
    new Set(expected),
  );
});

it("finds the type error that a change causes two packages away", async () => {
  const repository = await largeRepository("types", (index) =>
    index === 15 ? 'export { value } from "p7";\n' : importOf(index),
  );
  await repository.write(
    "packages/p7/src/index.ts",
    'export const value: string = "seven";\n',
  );
  await repository.git(["add", "--all"]);
  const { summary } = await runScan({
    repositoryRoot: repository.root,
    cache: false,
    sourceExcerpts: "exclude",
  });
  expect(summary.findings.map(({ location }) => location?.file)).toContain(
    "packages/p31/src/index.ts",
  );
});
