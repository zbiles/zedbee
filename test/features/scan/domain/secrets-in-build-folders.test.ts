import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";
/** Built at run time, so this file never holds something token-shaped. */
const TOKEN = `${"gh"}p_${[...DIGITS].map((_, index) => DIGITS[(index * 23 + 7) % 36]).join("")}`;

async function repositoryWithSecretsCheck() {
  const repository = await createGitRepository("zedbee-secret-folders-");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "secrets" ? "error" : "off"]),
      ),
    }),
  );
  await repository.write("package.json", '{"name":"fixture","private":true}');
  await repository.commitAll("base");
  return repository;
}

it.each(["build", "dist", "vendor", "generated", "out", "coverage"])(
  "scans committed files in %s for secrets",
  async (folder) => {
    const repository = await repositoryWithSecretsCheck();
    const path = `${folder}/settings.js`;
    const scan = async (source: string) => {
      await repository.write(path, source);
      await repository.git(["add", "--force", path]);
      const report = await runScan({
        repositoryRoot: repository.root,
        cache: false,
      });
      return {
        outcome: report.outcome,
        files: report.summary.findings.map(({ location }) => location?.file),
      };
    };

    expect(await scan("export const port = 1;\n")).toEqual({
      outcome: "pass",
      files: [],
    });
    expect(await scan(`export const token = "${TOKEN}";\n`)).toEqual({
      outcome: "blocked",
      files: [path],
    });
    await repository.commitAll("existing secret");
    expect(await scan(`// moved\nexport const token = "${TOKEN}";\n`)).toEqual({
      outcome: "pass",
      files: [],
    });
  },
);
