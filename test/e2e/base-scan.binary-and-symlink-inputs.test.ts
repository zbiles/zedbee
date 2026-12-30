import { rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../helpers/git-repository.js";
import {
  strictConfig,
  weakConfig,
  type JsonReport,
  temporaryDirectory,
  runBaseScan,
  createBaseFixture,
  expectNoSnapshots,
} from "./base-scan-fixture.js";

const boundedFormattingConfig = `${JSON.stringify({
  ...JSON.parse(strictConfig),
  git: { maxOutputBytes: 1024 },
})}\n`;

describe("committed base scans", () => {
  it("cleans both commit snapshots after a committed unsupported input makes the scan incomplete", async () => {
    const { repository, baseline } = await createBaseFixture();
    await repository.write("src/binary.js", "export\0binary\n");
    await repository.commitAll("committed unsupported input");
    const target = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const snapshotRoot = await temporaryDirectory(
      "zedbee-incomplete-snapshots-",
    );

    const result = await runBaseScan(repository, "main", [], {
      TMPDIR: snapshotRoot,
      TMP: snapshotRoot,
      TEMP: snapshotRoot,
    });
    const report = JSON.parse(result.stdout) as JsonReport;

    expect(result.exitCode, result.stderr).toBe(2);
    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      mode: "base",
      baseline,
      target,
      changedFileCount: 2,
    });
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          error: expect.objectContaining({
            code: "UNSUPPORTED_BINARY_INPUT",
          }),
        }),
      ]),
    );
    await expectNoSnapshots(snapshotRoot);
  });

  it("does not send an irrelevant changed binary through the bounded text diff", async () => {
    const repository = await createGitRepository();
    await repository.write(".zedbeerc.jsonc", boundedFormattingConfig);
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.git(["switch", "-c", "feature"]);
    await repository.write("src/value.ts", "export const value = 2;\n");
    await writeFile(join(repository.root, "asset.bin"), Buffer.alloc(4096, 0));
    await repository.commitAll("text and irrelevant binary");

    const report = await runScan({
      repositoryRoot: repository.root,
      baseRef: "main",
    });

    expect(report, JSON.stringify(report)).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      changedFileCount: 2,
    });
  });

  it("does not force a large binary baseline through the bounded text diff", async () => {
    const repository = await createGitRepository();
    await repository.write(".zedbeerc.jsonc", boundedFormattingConfig);
    await writeFile(join(repository.root, "value.dat"), Buffer.alloc(4096, 0));
    await writeFile(
      join(repository.root, "old.dat"),
      Buffer.concat([Buffer.alloc(4095, 0x61), Buffer.from([0])]),
    );
    await repository.commitAll("binary baseline");
    await repository.git(["switch", "-c", "feature"]);
    await repository.write("value.dat", "hello\n");
    await repository.git(["mv", "old.dat", "renamed.dat"]);
    await repository.write("renamed.dat", `${"a".repeat(4095)}\n`);
    await repository.commitAll("text target");

    const report = await runScan({
      repositoryRoot: repository.root,
      baseRef: "main",
    });

    expect(report, JSON.stringify(report)).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      changedFileCount: 2,
    });
  });

  it("keeps staged binary-to-text scans compatible with a low Git output cap", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        schemaVersion: 2,
        profile: "fast",
        git: { maxOutputBytes: 1024 },
        checks: { formatting: "error" },
      })}\n`,
    );
    await writeFile(join(repository.root, "value.dat"), Buffer.alloc(4096, 0));
    await repository.commitAll("binary baseline");
    await repository.write("value.dat", "hello\n");
    await repository.git(["add", "--", "value.dat"]);

    const report = await runScan({ repositoryRoot: repository.root });

    expect(report, JSON.stringify(report)).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      mode: "index",
      changedFileCount: 1,
    });
  });

  it.runIf(process.platform !== "win32")(
    "handles committed regular-file and symlink type changes without duplicate patch paths",
    async () => {
      const repository = await createGitRepository();
      await repository.write(".zedbeerc.jsonc", weakConfig);
      await repository.write("target.txt", "target\n");
      await repository.write("to-link.dat", "before\n");
      await symlink("target.txt", join(repository.root, "to-file.dat"));
      await repository.commitAll("baseline types");
      await repository.git(["switch", "-c", "feature"]);
      await rm(join(repository.root, "to-link.dat"));
      await symlink("target.txt", join(repository.root, "to-link.dat"));
      await rm(join(repository.root, "to-file.dat"));
      await repository.write("to-file.dat", "one\ntwo\n");
      await repository.commitAll("target types");

      const report = await runScan({
        repositoryRoot: repository.root,
        baseRef: "main",
      });

      expect(report, JSON.stringify(report)).toMatchObject({
        outcome: "pass",
        exitCode: 0,
        changedFileCount: 2,
      });
    },
  );

  it.runIf(process.platform !== "win32")(
    "handles staged regular-file and symlink type changes without duplicate patch paths",
    async () => {
      const repository = await createGitRepository();
      await repository.write(".zedbeerc.jsonc", weakConfig);
      await repository.write("target.txt", "target\n");
      await repository.write("to-link.dat", "before\n");
      await symlink("target.txt", join(repository.root, "to-file.dat"));
      await repository.commitAll("baseline types");
      await rm(join(repository.root, "to-link.dat"));
      await symlink("target.txt", join(repository.root, "to-link.dat"));
      await rm(join(repository.root, "to-file.dat"));
      await repository.write("to-file.dat", "one\ntwo\n");
      await repository.git(["add", "--all"]);

      const report = await runScan({ repositoryRoot: repository.root });

      expect(report, JSON.stringify(report)).toMatchObject({
        outcome: "pass",
        exitCode: 0,
        mode: "index",
        changedFileCount: 2,
      });
    },
  );

  it("fails closed for a relevant NUL beyond the first 8192 bytes", async () => {
    const repository = await createGitRepository();
    await repository.write(".zedbeerc.jsonc", strictConfig);
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.git(["switch", "-c", "feature"]);
    await repository.write(
      "src/late-nul.js",
      `${"export const value = 1;\n".repeat(400)}\0binary\n`,
    );
    await repository.commitAll("late NUL");

    const report = await runScan({
      repositoryRoot: repository.root,
      baseRef: "main",
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      checks: [
        expect.objectContaining({
          error: expect.objectContaining({
            code: "UNSUPPORTED_BINARY_INPUT",
            path: "src/late-nul.js",
          }),
        }),
      ],
    });
  });
});
