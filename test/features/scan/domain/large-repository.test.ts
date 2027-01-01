import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const PACKAGES = 40;

async function largeRepository() {
  const repository = await createGitRepository("zedbee-large-repository-");
  const json = (path: string, value: unknown) =>
    repository.write(path, JSON.stringify(value));
  await json("package.json", { private: true, workspaces: ["packages/*"] });
  await json(".zedbeerc.jsonc", {
    schemaVersion: 2,
    profile: "recommended",
    checks: Object.fromEntries(
      CHECK_IDS.map((id) => [id, id === "lint" ? "error" : "off"]),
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
    const folder = `packages/p${index}`;
    await json(`${folder}/package.json`, { name: `p${index}` });
    for (const name of ["tsconfig.json", "tsconfig.build.json"])
      await json(`${folder}/${name}`, {
        extends: "../../tsconfig.base.json",
        include: ["src"],
      });
    await repository.write(
      `${folder}/src/index.ts`,
      `export const value = ${index};\n`,
    );
  }
  await repository.commitAll("base");
  return repository;
}

async function lintedPackages(
  root: string,
): Promise<readonly (string | undefined)[]> {
  const { checks, outcome } = await runScan({
    repositoryRoot: root,
    cache: false,
    sourceExcerpts: "exclude",
  });
  expect(outcome, JSON.stringify(checks)).toBe("pass");
  return checks
    .filter(
      ({ checkId, status }) => checkId === "lint" && status === "completed",
    )
    .map(({ target }) => target);
}

it("lints only the changed package of a large repository", async () => {
  const repository = await largeRepository();
  await repository.write("packages/p7/src/index.ts", "export const value = 8;");
  await repository.git(["add", "--all"]);
  expect(await lintedPackages(repository.root)).toEqual(["packages/p7"]);
});

it("lints every package when their shared configuration changes", async () => {
  const repository = await largeRepository();
  await repository.write(
    "tsconfig.base.json",
    '{"compilerOptions":{"strict":true,"noEmit":true,"types":[]}}',
  );
  await repository.write("packages/p7/src/index.ts", "export const value = 8;");
  await repository.git(["add", "--all"]);
  expect(await lintedPackages(repository.root)).toHaveLength(PACKAGES);
});
