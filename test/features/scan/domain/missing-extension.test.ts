import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const WITHOUT_EXTENSION = 'import { a } from "./a";\nexport const b = a;\n';
const WITH_EXTENSION = WITHOUT_EXTENSION.replace("./a", "./a.js");

/** A NodeNext project, where relative imports must name a file extension. */
async function scanChange(before: string, after: string) {
  const repository = await createGitRepository("zedbee-Extension-");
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
    JSON.stringify({ name: "fixture", private: true, type: "module" }),
  );
  await repository.write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true, module: "nodenext", types: [] },
      include: ["src"],
    }),
  );
  await repository.write("src/a.ts", "export const a = 1;\n");
  await repository.write("src/b.ts", before);
  await repository.commitAll("base");
  await repository.write("src/b.ts", after);
  await repository.git(["add", "--all"]);
  return runScan({ repositoryRoot: repository.root, cache: false });
}

it("reports a missing import extension", async () => {
  const report = await scanChange("export {};\n", WITHOUT_EXTENSION);

  expect(report.outcome, JSON.stringify(report)).toBe("blocked");
  expect(report.summary.findings).toContainEqual(
    expect.objectContaining({
      rule: "typescript/TS2835",
      location: expect.objectContaining({ file: "src/b.ts" }),
    }),
  );
});

it("lets a commit add the missing extension", async () => {
  const report = await scanChange(WITHOUT_EXTENSION, WITH_EXTENSION);

  expect(report.outcome, JSON.stringify(report)).toBe("pass");
});
