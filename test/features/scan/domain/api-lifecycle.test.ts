import { join } from "node:path";
import { expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";
import * as api from "../../../../src/index.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

it("reuses an executor across more than 64 real workspace jobs and fresh scans", async () => {
  const repository = await createGitRepository("zedbee-api-workspaces-");
  await repository.write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      workspaces: ["packages/*"],
    }),
  );
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "fast",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "structuralSecurity" ? "error" : "off",
        ]),
      ),
    }),
  );
  for (let i = 0; i < 70; i++) {
    await repository.write(
      `packages/p${i}/package.json`,
      JSON.stringify({ name: `p${i}`, private: true }),
    );
    await repository.write(
      `packages/p${i}/value.js`,
      "export const value = 1;\n",
    );
  }
  await repository.commitAll("baseline");
  for (let i = 0; i < 70; i++)
    await repository.write(
      `packages/p${i}/value.js`,
      "export const value = 2;\n",
    );
  await repository.git(["add", "--all"]);
  const executor = createLocalAnalyzerExecutor({ concurrency: 4 });
  try {
    const first = await runScan({
      repositoryRoot: repository.root,
      executor,
      cache: false,
    });
    expect(first.summary.incomplete).toBe(0);
    expect(
      first.checks.filter((check) => check.status === "completed").length,
    ).toBeGreaterThan(64);
    await repository.write(
      "packages/p0/value.js",
      'export const value = eval("2");\n',
    );
    await repository.git(["add", "--all"]);
    const second = await runScan({
      repositoryRoot: repository.root,
      executor,
      cache: false,
    });
    expect(second.summary.incomplete).toBe(0);
    expect(
      second.summary.findings.some(
        (finding) => finding.location?.file === "packages/p0/value.js",
      ),
    ).toBe(true);
    const next = await executor.openSession();
    await next.close();
  } finally {
    await executor.close();
  }
});

it("scans a repository from any folder inside it", async () => {
  const repository = await createGitRepository("zedbee-api-scan-");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "secrets" ? "error" : "off"]),
      ),
    }),
  );
  await repository.write("nested/value.js", "export const value = 1;\n");
  await repository.commitAll("baseline");
  const cwd = join(repository.root, "nested");
  await repository.write("nested/value.js", "export const value = 2;\n");

  expect(await api.scan({ cwd, cache: false })).toMatchObject({
    changedFileCount: 0,
  });
  expect(
    await api.scan({ cwd, workingTree: true, cache: false }),
  ).toMatchObject({ outcome: "pass", exitCode: 0, changedFileCount: 1 });
});

it("exports only the scan and its vocabulary", () => {
  expect(Object.keys(api).sort()).toEqual(["CHECK_IDS", "PROFILE_IDS", "scan"]);
});
