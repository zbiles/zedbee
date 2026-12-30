import {
  chmod,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { sanitizeCheckResult } from "../../../../src/core/checks/results/sanitize-result.js";
import type { CheckResult } from "../../../../src/core/findings/types.js";
import { GitClient } from "../../../../src/core/git/client.js";
import type { GitBlobVisitor } from "../../../../src/core/git/snapshot/batch-object-stream.js";
import { GitCommandError } from "../../../../src/core/git/errors.js";
import { buildSnapshotPairOptimized } from "../../../../src/core/git/snapshot/build.js";
import { buildSnapshotPairSerial as buildSnapshotPair } from "../../../helpers/serial-snapshot-build.js";

import {
  validateReportableSnapshotPath,
  validateSnapshotPath,
} from "../../../../src/core/git/snapshot/path.js";
import {
  resetSnapshotFilesystem,
  snapshotRootFailure,
} from "./filesystem-mock.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import {
  pathExists,
  TEST_BLOB,
  unbornTryRun,
  treeRecord,
  debugRecord,
} from "./build-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./filesystem-mock.js")).mockSnapshotFilesystem(importOriginal),
);

afterEach(resetSnapshotFilesystem);

function stagedRecord(path = "value.ts"): string {
  return `100644 ${TEST_BLOB} 0\t${path}\0`;
}

describe.each([
  ["serial", buildSnapshotPair],
  ["optimized", buildSnapshotPairOptimized],
] as const)("buildSnapshotPair (%s)", (_mode, buildSnapshotPair) => {
  it("cleans an owned temporary root when canonicalization fails", async () => {
    snapshotRootFailure.failCanonicalization = true;
    const git = {
      async run() {
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    try {
      await expect(buildSnapshotPair("/repo", git)).rejects.toThrow(
        "canonicalization failed",
      );
      expect(snapshotRootFailure.temporaryParent).not.toBe("");
      expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
    } finally {
      snapshotRootFailure.failCanonicalization = false;
      snapshotRootFailure.temporaryParent = "";
    }
  });

  it("cleans an owned temporary root when snapshot directory creation fails", async () => {
    snapshotRootFailure.failTargetDirectoryCreation = true;
    const git = {
      async run() {
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    try {
      await expect(buildSnapshotPair("/repo", git)).rejects.toThrow(
        "target directory creation failed",
      );
      expect(snapshotRootFailure.temporaryParent).not.toBe("");
      expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
    } finally {
      snapshotRootFailure.failTargetDirectoryCreation = false;
      await rm(snapshotRootFailure.temporaryParent, {
        recursive: true,
        force: true,
      });
      snapshotRootFailure.temporaryParent = "";
    }
  });

  it("creates a canonical trusted snapshot root below the canonical OS temp root", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);
    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    const snapshotRoot = dirname(snapshots.targetDir);
    const canonicalTempRoot = await realpath(tmpdir());
    expect(isAbsolute(snapshotRoot)).toBe(true);
    expect(await realpath(snapshotRoot)).toBe(snapshotRoot);
    expect(relative(canonicalTempRoot, snapshotRoot)).not.toMatch(
      /^\.\.(?:[/\\]|$)/,
    );
    expect(basename(snapshotRoot)).toMatch(/^zedbee-snapshot-/);
    expect(await validateSnapshotPath(snapshotRoot)).toBe(snapshotRoot);

    const trustedReportPath = validateReportableSnapshotPath(snapshotRoot);
    const result = sanitizeCheckResult(
      {
        checkId: "snapshot-cleanup",
        status: "incomplete",
        durationMs: 0,
        findings: [],
        error: {
          code: "SNAPSHOT_CLEANUP_FAILED",
          message: "Zedbee could not remove its temporary snapshot.",
        },
      } as CheckResult,
      { temporaryPath: trustedReportPath },
    );
    expect(result.error?.temporaryPath).toBe(snapshotRoot);
  });

  it.each([
    ["non-Zedbee temp path", "/tmp/not-zedbee"],
    ["relative path", "."],
  ])("rejects a literal %s", async (_label, path) => {
    await expect(validateSnapshotPath(path)).rejects.toThrow();
    expect(() => validateReportableSnapshotPath(path)).toThrow();
  });

  it("rejects an existing directory outside the canonical temp root", async () => {
    const repository = await createGitRepository();

    await expect(validateSnapshotPath(repository.root)).rejects.toThrow();
    expect(() => validateReportableSnapshotPath(repository.root)).toThrow();
  });

  it.runIf(process.platform !== "win32")(
    "rejects a snapshot symlink whose realpath identity differs",
    async () => {
      const created = await mkdtemp(join(tmpdir(), "zedbee-snapshot-target-"));
      const canonicalTarget = await realpath(created);
      const link = `${canonicalTarget}-symlink`;
      await symlink(canonicalTarget, link, "dir");
      onTestFinished(async () => {
        await rm(link);
        await rm(canonicalTarget, { recursive: true });
      });

      await expect(validateSnapshotPath(link)).rejects.toThrow();
      expect(() => validateReportableSnapshotPath(link)).toThrow();
    },
  );

  it("cleans only its temporary parent and cleanup is idempotent", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);
    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    const temporaryParent = join(snapshots.targetDir, "..");

    await snapshots.cleanup();
    await snapshots.cleanup();

    expect(await pathExists(temporaryParent)).toBe(false);
    expect(await pathExists(repository.root)).toBe(true);
  });

  it("aborts a target blob read and removes its temporary snapshot root", async () => {
    let signalReceived = false;
    let markBlobReadStarted: (() => void) | undefined;
    const blobReadStarted = new Promise<void>((resolve) => {
      markBlobReadStarted = resolve;
    });
    const git = {
      async run(args: readonly string[]) {
        if (args[1] === "--stage") {
          return { stdout: stagedRecord(), stderr: "", exitCode: 0 };
        }
        if (args[1] === "--debug") {
          return { stdout: debugRecord(), stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      async streamBlobs(
        _objectIds: readonly string[],
        _visit: GitBlobVisitor,
        options: { signal?: AbortSignal } = {},
      ) {
        markBlobReadStarted?.();
        return new Promise<never>((_resolve, reject) => {
          const abort = () => {
            signalReceived = true;
            reject(
              new GitCommandError("GIT_ABORTED", "Git command was aborted."),
            );
          };
          if (options.signal?.aborted === true) {
            abort();
          } else {
            options.signal?.addEventListener("abort", abort, { once: true });
          }
        });
      },
      tryRun: unbornTryRun,
    } as unknown as GitClient;
    const controller = new AbortController();
    const build = buildSnapshotPair("/repo", git, controller.signal);
    await blobReadStarted;
    controller.abort();

    const failure = await build.then(
      () => new Error("snapshot construction unexpectedly completed"),
      (error: unknown) => error,
    );

    expect(signalReceived).toBe(true);
    expect(failure).toMatchObject({ code: "GIT_ABORTED" });
    expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
  });

  it("aborts a baseline blob read and removes its temporary snapshot root", async () => {
    let signalReceived = false;
    let markBaselineBlobReadStarted: (() => void) | undefined;
    const baselineBlobReadStarted = new Promise<void>((resolve) => {
      markBaselineBlobReadStarted = resolve;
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
        markBaselineBlobReadStarted?.();
        return new Promise<never>((_resolve, reject) => {
          const abort = () => {
            signalReceived = true;
            reject(
              new GitCommandError("GIT_ABORTED", "Git command was aborted."),
            );
          };
          if (options.signal?.aborted === true) {
            abort();
          } else {
            options.signal?.addEventListener("abort", abort, { once: true });
          }
        });
      },
      async tryRun() {
        return { stdout: TEST_BLOB, stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;
    const controller = new AbortController();
    const build = buildSnapshotPair("/repo", git, controller.signal);
    await baselineBlobReadStarted;
    controller.abort();

    await expect(build).rejects.toMatchObject({ code: "GIT_ABORTED" });
    expect(signalReceived).toBe(true);
    expect(await pathExists(snapshotRootFailure.temporaryParent)).toBe(false);
  });

  it.runIf(process.platform !== "win32")(
    "preserves a safe construction failure and validated path when construction cleanup also fails",
    async () => {
      const rawFailure =
        "RAW-CONSTRUCTION-FAILURE /private/unsafe/repository/path";
      const git = {
        async run(args: readonly string[]) {
          if (args[1] === "--stage") {
            return { stdout: stagedRecord(), stderr: "", exitCode: 0 };
          }
          if (args[1] === "--debug") {
            return { stdout: debugRecord(), stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        async streamBlobs() {
          await chmod(snapshotRootFailure.temporaryParent, 0o500);
          throw new Error(rawFailure);
        },
        tryRun: unbornTryRun,
      } as unknown as GitClient;
      onTestFinished(async () => {
        await chmod(snapshotRootFailure.temporaryParent, 0o700).catch(
          () => undefined,
        );
        await rm(snapshotRootFailure.temporaryParent, {
          recursive: true,
          force: true,
        });
      });

      let failure: unknown;
      try {
        await buildSnapshotPair("/repo", git);
      } catch (error) {
        failure = error;
      }
      const canonicalSnapshotRoot = await realpath(
        snapshotRootFailure.temporaryParent,
      );

      expect(failure).toMatchObject({
        name: "SnapshotConstructionCleanupError",
        constructionError: {
          code: "SNAPSHOT_CONSTRUCTION_FAILED",
        },
        temporaryPath: canonicalSnapshotRoot,
      });
      expect(String(failure)).not.toContain(rawFailure);
      expect(JSON.stringify(failure)).not.toContain(rawFailure);
    },
  );

  it.runIf(process.platform !== "win32")(
    "omits an unreportable path when construction cleanup finds changed identity",
    async () => {
      let movedSnapshotRoot: string | undefined;
      const rawFailure =
        "RAW-CONSTRUCTION-IDENTITY-FAILURE /private/unsafe/path";
      const git = {
        async run(args: readonly string[]) {
          if (args[1] === "--stage") {
            return { stdout: stagedRecord(), stderr: "", exitCode: 0 };
          }
          if (args[1] === "--debug") {
            return { stdout: debugRecord(), stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        async streamBlobs() {
          movedSnapshotRoot = `${snapshotRootFailure.temporaryParent}-moved`;
          await rename(snapshotRootFailure.temporaryParent, movedSnapshotRoot);
          await symlink(
            movedSnapshotRoot,
            snapshotRootFailure.temporaryParent,
            "dir",
          );
          throw new Error(rawFailure);
        },
        tryRun: unbornTryRun,
      } as unknown as GitClient;
      onTestFinished(async () => {
        await rm(snapshotRootFailure.temporaryParent, { force: true });
        if (movedSnapshotRoot !== undefined) {
          await rm(movedSnapshotRoot, { recursive: true, force: true });
        }
      });

      let failure: unknown;
      try {
        await buildSnapshotPair("/repo", git);
      } catch (error) {
        failure = error;
      }

      expect(failure).toMatchObject({
        name: "SnapshotConstructionCleanupError",
        constructionError: {
          code: "SNAPSHOT_CONSTRUCTION_FAILED",
        },
      });
      expect(
        (failure as { temporaryPath?: string }).temporaryPath,
      ).toBeUndefined();
      const serialized = `${String(failure)}${JSON.stringify(failure)}`;
      expect(serialized).not.toContain(rawFailure);
      expect(serialized).not.toContain(snapshotRootFailure.temporaryParent);
      expect(serialized).not.toContain(movedSnapshotRoot);
    },
  );
});
