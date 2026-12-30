import { LIMITS } from "../../../../src/shared/settings/limits.js";
import {
  chmod,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { GitClient } from "../../../../src/core/git/client.js";
import {
  consumeGitBatchBlobOutput,
  type GitBlobVisitor,
} from "../../../../src/core/git/snapshot/batch-object-stream.js";
import { GitCommandError } from "../../../../src/core/git/errors.js";
import { buildCommitSnapshotPair } from "../../../../src/core/git/snapshot/build.js";
import { countSnapshotFileLines } from "../../../../src/core/git/snapshot/count-lines.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import {
  resetSnapshotFilesystem,
  snapshotRootFailure,
} from "./filesystem-mock.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { pathExists, TEST_BLOB, treeRecord } from "./build-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./filesystem-mock.js")).mockSnapshotFilesystem(importOriginal),
);

afterEach(resetSnapshotFilesystem);

describe("buildCommitSnapshotPair", () => {
  it.each([
    ["malformed", Buffer.from(`${TEST_BLOB} tree 3\nabc\n`, "ascii")],
    ["truncated", Buffer.from(`${TEST_BLOB} blob 4\nabc`, "ascii")],
  ])(
    "cleans its temporary root after %s batch output",
    async (_kind, output) => {
      const git = {
        async run(args: readonly string[]) {
          if (args[0] === "ls-tree") {
            return { stdout: treeRecord(), stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        async streamBlobs(
          objectIds: readonly string[],
          visit: Parameters<typeof consumeGitBatchBlobOutput>[2],
        ) {
          async function* chunks() {
            yield output;
          }
          await consumeGitBatchBlobOutput(chunks(), objectIds, visit);
        },
      } as unknown as GitClient;

      await expect(
        buildCommitSnapshotPair("/repo", git, {
          baselineCommit: "baseline-oid",
          targetCommit: "target-oid",
        }),
      ).rejects.toMatchObject({ code: "GIT_COMMAND_FAILED" });
      expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
    },
  );

  it("terminates the batch and cleans its temporary root after a destination write fails", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = true;\n");
    await repository.commitAll("write failure fixture");
    const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    snapshotRootFailure.failBlobWrite = true;
    try {
      await expect(
        buildCommitSnapshotPair(
          repository.root,
          new GitClient(repository.root),
          { baselineCommit: commit, targetCommit: commit },
        ),
      ).rejects.toThrow("snapshot destination write failed");
      expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
    } finally {
      snapshotRootFailure.failBlobWrite = false;
    }
  });

  it("materializes SHA-256 commit blobs through the batch protocol", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "zedbee-sha256-"));
    onTestFinished(() => rm(repositoryRoot, { recursive: true, force: true }));
    await execa(
      "git",
      ["init", "--initial-branch=main", "--object-format=sha256"],
      { cwd: repositoryRoot },
    );
    await execa("git", ["config", "user.name", "Zedbee Test"], {
      cwd: repositoryRoot,
    });
    await execa("git", ["config", "user.email", "zedbee@example.invalid"], {
      cwd: repositoryRoot,
    });
    await writeFile(
      join(repositoryRoot, "value.bin"),
      Buffer.from([0x73, 0x68, 0x61, 0x32, 0x35, 0x36, 0x00]),
    );
    await execa("git", ["add", "--", "value.bin"], { cwd: repositoryRoot });
    await execa("git", ["commit", "--message", "sha256 blob"], {
      cwd: repositoryRoot,
    });
    const commit = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })
    ).stdout;
    expect(commit).toMatch(/^[\da-f]{64}$/u);

    const pair = await buildCommitSnapshotPair(
      repositoryRoot,
      new GitClient(repositoryRoot),
      { baselineCommit: commit, targetCommit: commit },
    );
    onTestFinished(pair.cleanup);

    expect(await readFile(join(pair.targetDir, "value.bin"))).toEqual(
      Buffer.from([0x73, 0x68, 0x61, 0x32, 0x35, 0x36, 0x00]),
    );
  });

  it.runIf(process.platform !== "win32")(
    "uses a constant number of Git processes for many committed files",
    async () => {
      const repository = await createGitRepository();
      for (let index = 0; index < 24; index += 1) {
        await repository.write(
          `src/file-${index}.ts`,
          `export const value${index} = ${index};\n`,
        );
      }
      await repository.commitAll("many blobs");
      const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;

      const shimRoot = await mkdtemp(join(tmpdir(), "zedbee-batch-count-"));
      onTestFinished(() => rm(shimRoot, { recursive: true, force: true }));
      const realGit = await realpath((await execa("which", ["git"])).stdout);
      const commandLog = join(shimRoot, "commands");
      const shim = join(shimRoot, "git");
      await writeFile(
        shim,
        [
          "#!/bin/sh",
          "log_command() {",
          '  while [ "$1" = "-c" ]; do shift 2; done',
          `  printf '%s %s\\n' "$1" "$2" >> ${JSON.stringify(commandLog)}`,
          "}",
          'log_command "$@"',
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
      );
      await chmod(shim, 0o755);
      const originalPath = process.env.PATH;
      process.env.PATH = `${shimRoot}${delimiter}${originalPath ?? ""}`;
      let pair: SnapshotPair | undefined;
      try {
        pair = await buildCommitSnapshotPair(
          repository.root,
          new GitClient(repository.root),
          { baselineCommit: commit, targetCommit: commit },
        );
      } finally {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
      }
      onTestFinished(pair.cleanup);

      const commands = (await readFile(commandLog, "utf8"))
        .trimEnd()
        .split("\n");
      expect(commands).toEqual([
        "ls-tree -r",
        "ls-tree -r",
        "cat-file --batch",
        "cat-file --batch",
      ]);
      expect(
        await readFile(join(pair.targetDir, "src/file-23.ts"), "utf8"),
      ).toBe("export const value23 = 23;\n");
    },
  );

  it("materializes an unchanged blob larger than the ordinary Git output cap", async () => {
    const repository = await createGitRepository();
    const largePath = join(repository.root, "unchanged-large.bin");
    const largeSize = LIMITS.git.outputBytes + 1;
    const handle = await open(largePath, "w");
    try {
      await handle.truncate(largeSize);
    } finally {
      await handle.close();
    }
    await repository.commitAll("large unchanged blob");
    const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const client = new GitClient(repository.root, {
      resourcePolicy: {
        warnAfterMs: undefined,
        timeoutMs: undefined,
        maxOutputBytes: LIMITS.git.outputBytes,
      },
    });

    const pair = await buildCommitSnapshotPair(repository.root, client, {
      baselineCommit: commit,
      targetCommit: commit,
    });
    onTestFinished(pair.cleanup);

    expect(
      (await stat(join(pair.baselineDir, "unchanged-large.bin"))).size,
    ).toBe(largeSize);
    expect((await stat(join(pair.targetDir, "unchanged-large.bin"))).size).toBe(
      largeSize,
    );
    expect(pair.unsupportedEntries).toEqual([
      { path: "unchanged-large.bin", kind: "binary" },
    ]);
  });

  it("materializes exact committed trees without changing a dirty index or working tree", async () => {
    const repository = await createGitRepository();
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("baseline");
    const baselineCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await repository.write("src/value.ts", "export const value = 2;\n");
    await repository.write("target-only.ts", "export const target = true;\n");
    await repository.commitAll("target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await repository.write("src/value.ts", "export const value = 3;\n");
    await repository.git(["add", "--", "src/value.ts"]);
    await repository.write("src/value.ts", "export const value = 4;\n");
    await repository.write("working-only.ts", "export const working = true;\n");
    const beforeIndex = await repository.git(["write-tree"]);
    const beforeHead = await repository.git(["rev-parse", "HEAD"]);

    const pair = await buildCommitSnapshotPair(
      repository.root,
      new GitClient(repository.root),
      { baselineCommit, targetCommit },
    );
    onTestFinished(pair.cleanup);

    expect(pair.baselineRef).toBe(baselineCommit);
    expect(pair.targetRef).toBe(targetCommit);
    expect(await readFile(join(pair.baselineDir, "src/value.ts"), "utf8")).toBe(
      "export const value = 1;\n",
    );
    expect(await readFile(join(pair.targetDir, "src/value.ts"), "utf8")).toBe(
      "export const value = 2;\n",
    );
    expect(await pathExists(join(pair.targetDir, "target-only.ts"))).toBe(true);
    expect(await pathExists(join(pair.targetDir, "working-only.ts"))).toBe(
      false,
    );
    expect(await repository.read("src/value.ts")).toBe(
      "export const value = 4;\n",
    );

    await pair.cleanup();
    expect((await repository.git(["write-tree"])).stdout).toBe(
      beforeIndex.stdout,
    );
    expect((await repository.git(["rev-parse", "HEAD"])).stdout).toBe(
      beforeHead.stdout,
    );
  });

  it("classifies target commit submodules, LFS pointers, and binary files", async () => {
    const repository = await createGitRepository();
    await repository.write("base.ts", "export const base = true;\n");
    await repository.commitAll("baseline");
    const baselineCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await repository.write(
      "large.dat",
      "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 42\n",
    );
    await writeFile(
      join(repository.root, "binary.dat"),
      Buffer.from([0x7a, 0x00, 0x62]),
    );
    await repository.git(["add", "--", "large.dat", "binary.dat"]);
    await repository.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${baselineCommit},vendor/demo`,
    ]);
    await repository.git(["commit", "--message", "target unsupported inputs"]);
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const pair = await buildCommitSnapshotPair(
      repository.root,
      new GitClient(repository.root),
      { baselineCommit, targetCommit },
    );
    onTestFinished(pair.cleanup);

    expect(pair.unsupportedEntries).toEqual([
      { path: "binary.dat", kind: "binary" },
      { path: "large.dat", kind: "git-lfs-pointer" },
      { path: "vendor/demo", kind: "submodule" },
    ]);
  });

  it("classifies a binary baseline and counts target text lines with constant memory", async () => {
    const repository = await createGitRepository();
    await writeFile(join(repository.root, "value.dat"), Buffer.alloc(4096, 0));
    await repository.commitAll("binary baseline");
    const baselineCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write("value.dat", "one\ntwo");
    await repository.commitAll("text target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const pair = await buildCommitSnapshotPair(
      repository.root,
      new GitClient(repository.root),
      { baselineCommit, targetCommit },
    );
    onTestFinished(pair.cleanup);

    expect(pair.baselineUnsupportedEntries).toEqual([
      { path: "value.dat", kind: "binary" },
    ]);
    expect(pair.unsupportedEntries).toEqual([]);
    expect(await countSnapshotFileLines(pair.targetDir, "value.dat")).toBe(2);
  });

  it("rejects invalid commit-tree paths before reading blobs", async () => {
    const calls: string[][] = [];
    const git = {
      async run(args: readonly string[]) {
        calls.push([...args]);
        if (args[0] === "ls-tree") {
          return {
            stdout:
              "100644 blob 0123456789012345678901234567890123456789\t../outside.ts\0",
            stderr: "",
            exitCode: 0,
          };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      async streamBlobs() {
        calls.push(["cat-file", "--batch"]);
        throw new Error("cat-file must not receive an invalid path");
      },
    } as unknown as GitClient;

    await expect(
      buildCommitSnapshotPair("/repo", git, {
        baselineCommit: "baseline-oid",
        targetCommit: "target-oid",
      }),
    ).rejects.toMatchObject({ code: "INVALID_INDEX_PATH" });
    expect(calls.some(([command]) => command === "cat-file")).toBe(false);
  });

  it("cleans its temporary root after commit snapshot construction fails", async () => {
    const git = {
      async run(args: readonly string[]) {
        if (args[0] === "ls-tree") {
          return { stdout: treeRecord(), stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      async streamBlobs() {
        throw new Error("commit snapshot construction failure");
      },
    } as unknown as GitClient;

    await expect(
      buildCommitSnapshotPair("/repo", git, {
        baselineCommit: "baseline-oid",
        targetCommit: "target-oid",
      }),
    ).rejects.toThrow("commit snapshot construction failure");
    expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
  });

  it("aborts a commit blob read and removes its temporary root", async () => {
    let signalReceived = false;
    let beginBlobRead: (() => void) | undefined;
    const blobReadStarted = new Promise<void>((resolve) => {
      beginBlobRead = resolve;
    });
    const git = {
      async run(args: readonly string[]) {
        if (args[0] === "ls-tree") {
          return { stdout: treeRecord(), stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      async streamBlobs(
        _objectIds: readonly string[],
        _visit: GitBlobVisitor,
        options: { signal?: AbortSignal } = {},
      ) {
        beginBlobRead?.();
        return new Promise<never>((_resolve, reject) => {
          const abort = () => {
            signalReceived = true;
            reject(
              new GitCommandError("GIT_ABORTED", "Git command was aborted."),
            );
          };
          options.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    } as unknown as GitClient;
    const controller = new AbortController();
    const build = buildCommitSnapshotPair(
      "/repo",
      git,
      { baselineCommit: "baseline-oid", targetCommit: "target-oid" },
      controller.signal,
    );
    await blobReadStarted;
    controller.abort();

    await expect(build).rejects.toMatchObject({ code: "GIT_ABORTED" });
    expect(signalReceived).toBe(true);
    expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
  });
});
