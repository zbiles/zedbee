import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { GitClient } from "../../../../src/core/git/client.js";
import type { GitBlobVisitor } from "../../../../src/core/git/snapshot/batch-object-stream.js";
import {
  buildCommitSnapshotPair,
  buildSnapshotPairOptimized,
} from "../../../../src/core/git/snapshot/build.js";
import { buildSnapshotPairSerial as buildSnapshotPair } from "../../../helpers/serial-snapshot-build.js";

import {
  resetSnapshotFilesystem,
  snapshotRootFailure,
} from "./filesystem-mock.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { pathExists, unbornTryRun, debugRecord } from "./build-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./filesystem-mock.js")).mockSnapshotFilesystem(importOriginal),
);

afterEach(resetSnapshotFilesystem);

const MAX_SYMLINK_TARGET_BYTES = 1024 * 1024;

describe.each([
  ["serial", buildSnapshotPair],
  ["optimized", buildSnapshotPairOptimized],
] as const)("buildSnapshotPair (%s)", (_mode, buildSnapshotPair) => {
  it.each(["a".repeat(40), "b".repeat(64)])(
    "rejects an oversized staged symlink before pulling its body and cleans up (%s)",
    async (objectId) => {
      let bodyPulls = 0;
      const git = {
        async run(args: readonly string[]) {
          if (args[1] === "--stage") {
            return {
              stdout: `120000 ${objectId} 0\tlink.txt\0`,
              stderr: "",
              exitCode: 0,
            };
          }
          if (args[1] === "--debug") {
            return { stdout: debugRecord("link.txt"), stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        async streamBlobs(ids: readonly string[], visit: GitBlobVisitor) {
          if (ids.length === 0) return;
          await visit({
            objectId,
            size: MAX_SYMLINK_TARGET_BYTES + 1,
            chunks: {
              async *[Symbol.asyncIterator]() {
                bodyPulls += 1;
                throw new Error("oversized symlink body must not be pulled");
              },
            },
          });
        },
        tryRun: unbornTryRun,
      } as unknown as GitClient;

      await expect(buildSnapshotPair("/repo", git)).rejects.toMatchObject({
        code: "INVALID_INDEX_PATH",
        message: "Zedbee refused an invalid selected repository path.",
      });
      expect(bodyPulls).toBe(0);
      expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
    },
  );

  it("rejects an oversized committed symlink before pulling its body", async () => {
    const objectId = "c".repeat(64);
    let bodyPulls = 0;
    const git = {
      async run(args: readonly string[]) {
        return {
          stdout:
            args.at(-1) === "target-oid"
              ? `120000 blob ${objectId}\tlink.txt\0`
              : "",
          stderr: "",
          exitCode: 0,
        };
      },
      async streamBlobs(ids: readonly string[], visit: GitBlobVisitor) {
        if (ids.length === 0) return;
        await visit({
          objectId,
          size: MAX_SYMLINK_TARGET_BYTES + 1,
          chunks: {
            async *[Symbol.asyncIterator]() {
              bodyPulls += 1;
              throw new Error("oversized symlink body must not be pulled");
            },
          },
        });
      },
    } as unknown as GitClient;

    await expect(
      buildCommitSnapshotPair("/repo", git, {
        baselineCommit: "baseline-oid",
        targetCommit: "target-oid",
      }),
    ).rejects.toMatchObject({ code: "INVALID_INDEX_PATH" });
    expect(bodyPulls).toBe(0);
    expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
  });

  it("rejects unresolved index stages", async () => {
    const repository = await createGitRepository();
    await repository.write("conflict.ts", "export const side = 'base';\n");
    await repository.commitAll("base");
    await repository.git(["checkout", "-b", "other"]);
    await repository.write("conflict.ts", "export const side = 'other';\n");
    await repository.commitAll("other");
    await repository.git(["checkout", "main"]);
    await repository.write("conflict.ts", "export const side = 'main';\n");
    await repository.commitAll("main");
    const merge = await repository.git(["merge", "other"]);
    expect(merge.exitCode).not.toBe(0);

    await expect(
      buildSnapshotPair(repository.root, new GitClient(repository.root)),
    ).rejects.toMatchObject({ code: "UNRESOLVED_INDEX" });
  });

  it.each(["../outside.ts", "/absolute/outside.ts", ""])(
    "rejects an invalid staged path before checkout-index: %j",
    async (invalidPath) => {
      const calls: readonly string[][] = [];
      const mutableCalls = calls as string[][];
      const git = {
        async run(args: readonly string[]) {
          mutableCalls.push([...args]);
          if (args[0] === "ls-files" && args[1] === "--stage") {
            return {
              stdout: `100644 0123456789012345678901234567890123456789 0\t${invalidPath}\0`,
              stderr: "",
              exitCode: 0,
            };
          }
          if (args[0] === "checkout-index") {
            throw new Error("checkout-index must not receive an invalid path");
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        tryRun: unbornTryRun,
      } as unknown as GitClient;

      await expect(buildSnapshotPair("/repo", git)).rejects.toMatchObject({
        code: "INVALID_INDEX_PATH",
      });
      expect(
        mutableCalls.some(([command]) => command === "checkout-index"),
      ).toBe(false);
    },
  );

  it("rejects malformed staged-entry output before checkout", async () => {
    const calls: string[][] = [];
    const git = {
      async run(args: readonly string[]) {
        calls.push([...args]);
        if (args[0] === "ls-files" && args[1] === "--stage") {
          return {
            stdout:
              "100644 0123456789012345678901234567890123456789 0\tvalid.ts",
            stderr: "",
            exitCode: 0,
          };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      tryRun: unbornTryRun,
    } as unknown as GitClient;

    await expect(buildSnapshotPair("/repo", git)).rejects.toMatchObject({
      code: "INVALID_INDEX_PATH",
    });
    expect(calls.some(([command]) => command === "checkout-index")).toBe(false);
  });

  it("records submodule gitlinks as unsupported index entries", async () => {
    const repository = await createGitRepository();
    await repository.write("root.ts", "export const root = true;\n");
    await repository.commitAll("root");
    const head = await repository.git(["rev-parse", "HEAD"]);
    await repository.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${head.stdout},vendor/demo`,
    ]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(snapshots.unsupportedEntries).toContainEqual({
      path: "vendor/demo",
      kind: "submodule",
    });
  });

  it("records LFS pointers and binary files without exposing their contents", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "large.dat",
      "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 42\n",
    );
    await writeFile(
      join(repository.root, "binary.dat"),
      Buffer.from([0x7a, 0x00, 0x62]),
    );
    await repository.git(["add", "--", "large.dat", "binary.dat"]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(snapshots.unsupportedEntries).toEqual([
      { path: "binary.dat", kind: "binary" },
      { path: "large.dat", kind: "git-lfs-pointer" },
    ]);
  });

  it("classifies a NUL anywhere in a staged regular blob as binary", async () => {
    const repository = await createGitRepository();
    const bytes = Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]);
    await writeFile(join(repository.root, "late-nul.bin"), bytes);
    await repository.git(["add", "--", "late-nul.bin"]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(snapshots.unsupportedEntries).toContainEqual({
      path: "late-nul.bin",
      kind: "binary",
    });
  });
});
