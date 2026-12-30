import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  preparePackagedCli,
  removePackagedCli,
  createInstalledRepository,
  runZedbee,
  runPackagedCli,
  temporaryJsonReports,
} from "./packaged-cli-fixture.js";

beforeAll(preparePackagedCli);

afterAll(removePackagedCli);

describe("packaged Zedbee CLI", () => {
  it("scans committed branch findings in base mode from the packed CLI", async () => {
    const repository = await createInstalledRepository();
    const baseline = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write("src/branch.ts", "export const branch={value:1}\n");
    await repository.commitAll("committed branch finding");
    const target = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const beforeTree = (await repository.git(["write-tree"])).stdout;
    const beforeStatus = (
      await repository.git(["status", "--porcelain=v1", "-z"])
    ).stdout;

    const result = await runPackagedCli(repository.root, [
      "scan",
      "--base",
      baseline,
      "--format",
      "json",
    ]);
    const report = JSON.parse(result.stdout) as {
      mode: string;
      baseline: string | null;
      target: string | null;
      requestedBase?: string;
      changedFileCount: number | null;
      outcome: string;
      exitCode: number;
      checks: Array<{
        checkId: string;
        findings: Array<{ location?: { file: string } }>;
      }>;
    };

    expect(result.exitCode, result.stderr).toBe(1);
    expect(report).toMatchObject({
      mode: "base",
      baseline,
      target,
      requestedBase: baseline,
      changedFileCount: 1,
      outcome: "blocked",
      exitCode: 1,
    });
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "formatting",
          findings: expect.arrayContaining([
            expect.objectContaining({
              location: expect.objectContaining({ file: "src/branch.ts" }),
            }),
          ]),
        }),
      ]),
    );
    expect((await repository.git(["write-tree"])).stdout).toBe(beforeTree);
    expect(
      (await repository.git(["status", "--porcelain=v1", "-z"])).stdout,
    ).toBe(beforeStatus);
  });

  it("passes formatted staged code and leaves Git state unchanged", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);
    const before = await repository.git(["status", "--porcelain=v1", "-z"]);

    const reportsBefore = await temporaryJsonReports();
    const result = await runZedbee(repository.root);
    const reportsAfter = await temporaryJsonReports();
    const after = await repository.git(["status", "--porcelain=v1", "-z"]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 2,
      outcome: "pass",
      exitCode: 0,
      target: "index",
    });
    expect(after.stdout).toBe(before.stdout);
    expect(reportsAfter).toEqual(reportsBefore);
  });

  it("blocks an attributed staged formatting regression", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value={answer:42}\n");
    await repository.git(["add", "--", "value.ts"]);

    const result = await runZedbee(repository.root);
    const report = JSON.parse(result.stdout) as {
      outcome: string;
      checks: Array<{
        checkId: string;
        findings: Array<{ location: { file: string; startLine: number } }>;
      }>;
    };

    expect(result.exitCode).toBe(1);
    expect(report.outcome).toBe("blocked");
    const formatting = report.checks.find(
      ({ checkId }) => checkId === "formatting",
    );
    expect(formatting?.findings[0]?.location).toMatchObject({
      file: "value.ts",
      startLine: 1,
    });
  });

  it("scans the staged regression even after the working tree is formatted", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value={answer:42}\n");
    await repository.git(["add", "--", "value.ts"]);
    await repository.write(
      "value.ts",
      "export const value = { answer: 42 };\n",
    );

    const result = await runZedbee(repository.root);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "blocked",
      exitCode: 1,
    });
  });

  it("does not block pre-existing formatting outside staged lines", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "const existing={answer:42}\n");
    await repository.commitAll("existing formatting debt");
    await repository.write(
      "value.ts",
      "const existing={answer:42}\nexport const added = true;\n",
    );
    await repository.git(["add", "--", "value.ts"]);

    const result = await runZedbee(repository.root);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "pass",
      exitCode: 0,
    });
  });
});

it("runs project ESLint through the installed package's supervised worker", async () => {
  const repository = await createInstalledRepository();
  await repository.write(
    "package.json",
    JSON.stringify({
      name: "native-eslint",
      private: true,
      type: "module",
      devDependencies: { eslint: "9.39.5" },
    }),
  );
  await repository.write(
    "package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { devDependencies: { eslint: "9.39.5" } },
        "node_modules/eslint": { version: "9.39.5" },
      },
    }),
  );
  const { CHECK_IDS } = await import("../../src/core/catalog/check-ids.js");
  const checks = Object.fromEntries(
    CHECK_IDS.filter(
      (id) => !["reactCorrectness", "reactAccessibility"].includes(id),
    ).map((id) => [
      id,
      id === "lint" ? { engine: "project", severity: "error" } : "off",
    ]),
  );
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({ schemaVersion: 2, profile: "recommended", checks }),
  );
  await repository.write(
    "eslint.config.mjs",
    "export default [{rules:{'no-undef':'warn'}}];\n",
  );
  await repository.write("native.js", "export const clean=1;\n");
  await repository.commitAll("project baseline");
  const { persistProjectEslintTrust } =
    await import("../../src/features/lint/domain/project/trust.js");
  await persistProjectEslintTrust(repository.root, ".", "execute");
  await repository.write("native.js", "undefinedValue();\n");
  await repository.git(["add", "native.js"]);
  const result = await runZedbee(repository.root, "json", ["--no-service"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.summary.warnings).toBe(1);
  expect(
    report.checks.find((check: { checkId: string }) => check.checkId === "lint")
      .eslintAnalysis,
  ).toMatchObject({ version: "9.39.5", messages: "redacted" });
});
