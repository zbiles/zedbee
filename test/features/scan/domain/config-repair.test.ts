import { describe, expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const config = {
  compilerOptions: {
    strict: true,
    types: [],
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "bundler",
  },
  include: ["src"],
};

const BROKEN: Record<string, string | undefined> = {
  "is missing": undefined,
  "is not valid JSON": "{ nope",
  "extends a missing file": JSON.stringify({
    ...config,
    extends: "./gone.json",
  }),
  "has an unknown option value": JSON.stringify({
    ...config,
    compilerOptions: { ...config.compilerOptions, target: "nope" },
  }),
};

async function repositoryWith(tsconfig: string | undefined) {
  const repository = await createGitRepository("zedbee-config-repair-");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "lint" || id === "types" ? { severity: "error" } : "off",
        ]),
      ),
    }),
  );
  await repository.write(
    "package.json",
    JSON.stringify({ name: "fixture", private: true }),
  );
  await repository.write(
    "src/old.ts",
    'export const old: number = "already wrong";\n',
  );
  await repository.write("src/edited.ts", "export const edited = 1;\n");
  if (tsconfig !== undefined) await repository.write("tsconfig.json", tsconfig);
  await repository.commitAll("base");
  return repository;
}

describe("a last commit whose tsconfig cannot be loaded", () => {
  it.each(Object.keys(BROKEN))(
    "lets the next commit repair it when it %s",
    async (problem) => {
      const repository = await repositoryWith(BROKEN[problem]);
      await repository.write("tsconfig.shared.json", JSON.stringify(config));
      await repository.write(
        "tsconfig.json",
        JSON.stringify({ extends: "./tsconfig.shared.json", include: ["src"] }),
      );
      await repository.write("src/edited.ts", "export const edited = 2;\n");
      await repository.git(["add", "--all"]);

      const report = await runScan({
        repositoryRoot: repository.root,
        cache: false,
      });

      expect(report.outcome, JSON.stringify(report)).toBe("pass");
    },
  );

  // The unchanged file is wrong too. Only an honest comparison leaves it out.
  it.each(Object.keys(BROKEN))(
    "reports only new type errors when it %s",
    async (problem) => {
      const repository = await repositoryWith(BROKEN[problem]);
      await repository.write("tsconfig.json", JSON.stringify(config));
      await repository.write(
        "src/edited.ts",
        'export const edited: number = "new";\n',
      );
      await repository.git(["add", "--all"]);

      const report = await runScan({
        repositoryRoot: repository.root,
        cache: false,
      });

      expect(report.outcome, JSON.stringify(report)).toBe("blocked");
      expect(
        report.summary.findings
          .filter(({ attribution }) => attribution.staged)
          .map(({ rule, location }) => [rule, location?.file]),
      ).toEqual([["typescript/TS2322", "src/edited.ts"]]);
    },
  );

  it("names the staged config when that one is broken too", async () => {
    const repository = await repositoryWith("{ nope");
    await repository.write("tsconfig.json", "{ still wrong");
    await repository.write("src/edited.ts", "export const edited = 2;\n");
    await repository.git(["add", "--all"]);

    const report = await runScan({
      repositoryRoot: repository.root,
      cache: false,
    });

    expect(report.outcome).toBe("incomplete");
    for (const checkId of ["lint", "types"])
      expect(report.checks).toContainEqual(
        expect.objectContaining({
          checkId,
          error: expect.objectContaining({
            code: "TYPESCRIPT_CONFIG_INVALID",
            path: "tsconfig.json",
            snapshot: "staged",
          }),
        }),
      );
  });
});
