import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

it("checks files that a config includes from outside its own folder", async () => {
  const repository = await createGitRepository("zedbee-config-include-");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "types" ? { severity: "error" } : "off",
        ]),
      ),
    }),
  );
  await repository.write(
    "package.json",
    JSON.stringify({ name: "fixture", private: true }),
  );
  await repository.write(
    "test/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "esnext",
        moduleResolution: "bundler",
        types: [],
      },
      include: ["../src/**/*", "./**/*"],
    }),
  );
  await repository.write(
    "src/a.ts",
    "export function a(x: number) {\n  return x;\n}\n",
  );
  await repository.write(
    "src/b.ts",
    'import { a } from "./a";\nexport const b = a(1);\n',
  );
  await repository.write(
    "test/a.ts",
    'import { a } from "../src/a";\nexport const used = typeof a;\n',
  );
  await repository.commitAll("base");
  await repository.write(
    "src/a.ts",
    "export function a(x: string) {\n  return x;\n}\n",
  );
  await repository.git(["add", "--all"]);

  const report = await runScan({
    repositoryRoot: repository.root,
    cache: false,
  });

  expect(report.outcome, JSON.stringify(report)).toBe("blocked");
  expect(
    report.summary.findings.map(({ rule, location }) => [rule, location?.file]),
  ).toEqual([["typescript/TS2345", "src/b.ts"]]);
});
