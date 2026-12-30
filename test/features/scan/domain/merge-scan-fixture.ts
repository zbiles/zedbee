import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

export async function fixture() {
  const repo = await createGitRepository("zedbee-merge-scan-");
  await repo.write("package.json", '{"name":"merge-fixture","private":true}\n');
  await repo.write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true },
      include: ["**/*.ts"],
    }),
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          { severity: id === "types" ? "error" : "off" },
        ]),
      ),
    }),
  );
  await repo.write(
    "summarize.ts",
    "export const advisoryLabel = () => 'label';\n",
  );
  await repo.write(
    "main-caller.ts",
    "import { advisoryLabel } from './summarize';\nexport const label = advisoryLabel();\n",
  );
  await repo.commitAll("base");
  await repo.git(["branch", "incoming"]);
  return repo;
}

export const scan = (repositoryRoot: string) =>
  runScan({
    repositoryRoot,
    merge: "auto",
    mergeEnvironment: {},
    cache: false,
    sourceExcerpts: "exclude",
  });
