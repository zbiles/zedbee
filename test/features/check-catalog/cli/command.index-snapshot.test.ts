import { TEMPORARY_FOLDERS } from "../../../../src/shared/temporary-folders.js";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { GitClient } from "../../../../src/core/git/client.js";
import * as changeSetModule from "../../../../src/core/git/read-change-set.js";
import { SnapshotError } from "../../../../src/core/git/snapshot/path.js";
import { SnapshotConstructionCleanupError } from "../../../../src/core/git/snapshot/construction-error.js";
import * as snapshotModule from "../../../../src/core/git/snapshot/build.js";
import { validateSnapshotPath } from "../../../../src/core/git/snapshot/path.js";
import * as inspectionModule from "../../../../src/core/project/inspect-repository.js";
import { terminal } from "./command-fixture.js";

describe("executeChecksCommand", () => {
  it
    .runIf(process.platform !== "win32")
    .each(["textconv", "command", "fsmonitor"] as const)(
    "does not execute a configured Git %s helper",
    async (helper) => {
      const repository = await createGitRepository();
      await repository.write(
        "package.json",
        '{"name":"fixture","private":true}\n',
      );
      await repository.write(".gitattributes", "*.js diff=sentinel\n");
      await repository.write("src/value.js", "export const value = 1;\n");
      await repository.commitAll("baseline");
      await repository.write("src/value.js", "export const value = 2;\n");
      await repository.git(["add", "--", "src/value.js"]);
      const marker = join(repository.root, "GIT_HELPER_EXECUTED");
      const script = join(repository.root, "git-helper.sh");
      await repository.write(
        "git-helper.sh",
        `#!/bin/sh\nprintf executed > '${marker}'\n${helper === "textconv" ? 'cat "$1"\n' : ""}`,
      );
      await chmod(script, 0o755);
      await repository.git([
        "config",
        helper === "fsmonitor" ? "core.fsmonitor" : `diff.sentinel.${helper}`,
        script,
      ]);
      // Prove that this Git installation exercises the helper without Zedbee's policy.
      await repository.git(
        helper === "fsmonitor"
          ? ["ls-files", "--stage"]
          : ["diff", "--cached", "--ext-diff"],
      );
      await expect(realpath(marker)).resolves.toEqual(expect.any(String));
      await rm(marker);

      const result = await executeChecksCommand(
        { cwd: repository.root, format: "json", color: false },
        terminal(),
      );

      expect(result.exitCode).toBe(0);
      expect(result.checks.map(({ id }) => id)).toEqual(CHECK_IDS);
      expect(
        result.checks.find(({ id }) => id === "formatting")?.applicability,
      ).toBe("applicable");
      await expect(realpath(marker)).rejects.toThrow();
    },
  );

  it("keeps configuration and applicability on one captured index when staging changes", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value = 2;\n");
    await repository.git(["add", "--", "src/value.js"]);
    const originalRun = GitClient.prototype.run;
    let changedIndex = false;
    let selectedIndexPath: string | undefined;
    const read = vi
      .spyOn(GitClient.prototype, "run")
      .mockImplementation(async function (this: GitClient, args, options) {
        const output = await originalRun.call(this, args, options);
        if (
          !changedIndex &&
          args[0] === "ls-files" &&
          args.includes("--stage")
        ) {
          changedIndex = true;
          selectedIndexPath = this.selectedComparison?.indexPath;
          await repository.git(["reset", "HEAD", "--", "src/value.js"]);
        }
        return output;
      });
    onTestFinished(() => read.mockRestore());

    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      terminal(),
    );

    expect(changedIndex).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(
      result.checks.find(({ id }) => id === "formatting")?.applicability,
    ).toBe("applicable");
    expect(
      (await repository.git(["diff", "--cached", "--name-only"])).stdout,
    ).toBe("");
    expect(selectedIndexPath).toEqual(expect.any(String));
    await expect(realpath(selectedIndexPath!)).rejects.toThrow();
  });

  it("describes the indexed policy when the working configuration differs", async () => {
    const repository = await createGitRepository();
    const indexedConfig = {
      schemaVersion: 2,
      profile: "fast",
      checks: { formatting: "error" },
    } as const;
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify(indexedConfig)}\n`,
    );
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.git(["add", "--", "src/value.js"]);
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        ...indexedConfig,
        checks: { formatting: "off" },
      })}\n`,
    );
    const io = terminal();

    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );

    expect(result.exitCode).toBe(0);
    expect(result.checks.find(({ id }) => id === "formatting")?.severity).toBe(
      "error",
    );
  });
});

describe("checks command snapshot error reporting", () => {
  it("does not construct snapshots when change-set selection fails", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const read = vi
      .spyOn(changeSetModule, "discoverStagedChangeSet")
      .mockRejectedValueOnce(new Error("Read failed"));
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValue(new Error("Snapshot should not be started"));
    onTestFinished(() => {
      read.mockRestore();
      build.mockRestore();
    });
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(build).not.toHaveBeenCalled();
  });

  it("reports an individual construction failure", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValueOnce(
        new SnapshotError(
          "SNAPSHOT_CONSTRUCTION_FAILED",
          "Construction failed.",
        ),
      );
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain(
      "Zedbee could not construct the staged snapshots.",
    );
    expect(io.stderr.join("")).not.toContain("cleanup");
  });

  it("retains inspection and cleanup diagnoses when both fail", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const originalBuild = snapshotModule.buildSnapshotPair;
    const inspection = vi
      .spyOn(inspectionModule, "inspectRepository")
      .mockRejectedValue(new Error("Synthetic inspection failure"));
    onTestFinished(() => inspection.mockRestore());
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockImplementationOnce(async (...args) => {
        const pair = await originalBuild(...args);
        onTestFinished(pair.cleanup);
        return {
          ...pair,
          cleanup: async () => {
            throw new Error("Synthetic cleanup failure");
          },
        };
      });
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain(
      "could not inspect the staged snapshot",
    );
    expect(io.stderr.join("")).toContain(
      "could not remove its temporary snapshot",
    );
    expect(io.stderr.join("")).toContain("Retained snapshot");
  });

  it("reports a retained temporary tree when construction and cleanup fail", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const retained = await mkdtemp(join(tmpdir(), TEMPORARY_FOLDERS.snapshot));
    onTestFinished(() => rm(retained, { recursive: true, force: true }));
    const temporaryPath = await validateSnapshotPath(retained);
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValueOnce(
        new SnapshotConstructionCleanupError(
          new SnapshotError(
            "SNAPSHOT_CONSTRUCTION_FAILED",
            "Could not construct snapshots.",
          ),
          temporaryPath,
        ),
      );
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain("snapshot construction and cleanup");
    expect(io.stderr.join("")).toContain(temporaryPath);
  });
});
