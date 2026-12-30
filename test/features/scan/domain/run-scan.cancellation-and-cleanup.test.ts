import { mkdtemp, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { GitCommandError } from "../../../../src/core/git/errors.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import { SnapshotConstructionCleanupError } from "../../../../src/core/git/snapshot/construction-error.js";
import { SnapshotError } from "../../../../src/core/git/snapshot/path.js";
import { validateSnapshotPath } from "../../../../src/core/git/snapshot/path.js";
import {
  runScan,
  passing,
  blocking,
  dependencies,
} from "./run-scan-fixture.js";

describe("runScan", () => {
  it("propagates its abort signal to staged change discovery", async () => {
    const controller = new AbortController();
    let resolveStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let receivedSignal: AbortSignal | undefined;
    const deps = dependencies([], {
      readIndexChangeSet: async (_git, signal?: AbortSignal) => {
        receivedSignal = signal;
        resolveStarted?.();
        return new Promise<ChangeSet>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () =>
              reject(
                new GitCommandError("GIT_ABORTED", "Git command was aborted."),
              ),
            { once: true },
          );
        });
      },
    });

    const pending = runScan({
      repositoryRoot: "/repo",
      signal: controller.signal,
      dependencies: deps,
    });
    await started;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "GIT_ABORTED" });
    expect(receivedSignal).toBe(controller.signal);
  });

  it("propagates its abort signal to snapshot construction", async () => {
    const controller = new AbortController();
    let resolveStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let receivedSignal: AbortSignal | undefined;
    const deps = dependencies([], {
      buildIndexSnapshots: async (
        _repositoryRoot,
        _git,
        signal?: AbortSignal,
      ) => {
        receivedSignal = signal;
        resolveStarted?.();
        return new Promise<SnapshotPair>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () =>
              reject(
                new GitCommandError("GIT_ABORTED", "Git command was aborted."),
              ),
            { once: true },
          );
        });
      },
    });

    const pending = runScan({
      repositoryRoot: "/repo",
      signal: controller.signal,
      dependencies: deps,
    });
    await started;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "GIT_ABORTED" });
    expect(receivedSignal).toBe(controller.signal);
  });

  it("cleans snapshots and preserves the abort outcome after construction", async () => {
    const controller = new AbortController();
    const abortError = new GitCommandError(
      "GIT_ABORTED",
      "Git command was aborted.",
    );
    let cleanupCalls = 0;
    let resolveDispatchStarted: (() => void) | undefined;
    const dispatchStarted = new Promise<void>((resolve) => {
      resolveDispatchStarted = resolve;
    });
    const deps = dependencies([], {
      buildIndexSnapshots: async () => ({
        baselineDir: "/tmp/baseline",
        targetDir: "/tmp/target",
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => {
          cleanupCalls++;
        },
      }),
      dispatch: async (_adapters, { signal }) => {
        resolveDispatchStarted?.();
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(abortError), {
            once: true,
          });
        });
      },
    });

    const pending = runScan({
      repositoryRoot: "/repo",
      signal: controller.signal,
      dependencies: deps,
    });
    await dispatchStarted;
    controller.abort();

    await expect(pending).rejects.toBe(abortError);
    expect(cleanupCalls).toBe(1);
  });

  it("preserves findings and disclosures when snapshot cleanup fails", async () => {
    const calls: string[] = [];
    const created = await mkdtemp(join(tmpdir(), "zedbee-snapshot-cleanup-"));
    const canonicalSnapshotRoot = await realpath(created);
    onTestFinished(() => rm(canonicalSnapshotRoot, { recursive: true }));
    const cleanupConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      failOnIncomplete: false,
      checks: { formatting: "error", lint: "error" },
    });
    const deps = dependencies(calls, {
      loadIndexConfig: async () => cleanupConfig,
      buildIndexSnapshots: async () => ({
        baselineDir: join(canonicalSnapshotRoot, "baseline"),
        targetDir: join(canonicalSnapshotRoot, "target"),
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => {
          throw new Error("sensitive cleanup failure");
        },
      }),
      dispatch: async (_adapters, _context, options) => {
        options?.onEvent?.({
          type: "network-disclosure",
          checkId: "vulnerabilities",
          target: ".",
          timestamp: 1,
          services: ["api.osv.dev"],
          metadata: ["package names", "versions"],
        });
        return [
          {
            result: passing,
            policy: Object.freeze({ ...cleanupConfig.checks.formatting }),
          },
          {
            result: blocking,
            policy: Object.freeze({ ...cleanupConfig.checks.lint }),
          },
        ];
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      summary: { passed: 1, failed: 1, incomplete: 1 },
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["api.osv.dev"],
          metadata: ["package names", "versions"],
        },
      ],
    });
    expect(report.checks.map(({ checkId }) => checkId)).toEqual([
      "formatting",
      "lint",
      "zedbee",
    ]);
    expect(report.checks.at(-1)?.error).toMatchObject({
      code: "SNAPSHOT_CLEANUP_FAILED",
      temporaryPath: canonicalSnapshotRoot,
      remediation:
        "Inspect and remove the listed Zedbee snapshot, then verify temporary-directory permissions or locks. A persistent filesystem or path-identity problem can cause later cleanups to fail and leave additional snapshots.",
    });
    expect(JSON.stringify(report)).not.toContain("sensitive cleanup failure");
  });

  it.runIf(process.platform !== "win32")(
    "preserves findings without exposing a snapshot path when cleanup validation fails",
    async () => {
      const calls: string[] = [];
      const created = await mkdtemp(
        join(tmpdir(), "zedbee-snapshot-identity-"),
      );
      const canonicalSnapshotRoot = await realpath(created);
      const movedSnapshotRoot = `${canonicalSnapshotRoot}-moved`;
      onTestFinished(async () => {
        await rm(canonicalSnapshotRoot, { force: true });
        await rm(movedSnapshotRoot, { recursive: true, force: true });
      });
      const cleanupConfig = resolveConfig({
        schemaVersion: 2,
        profile: "recommended",
        failOnIncomplete: false,
        checks: { formatting: "error", lint: "error" },
      });
      const deps = dependencies(calls, {
        loadIndexConfig: async () => cleanupConfig,
        buildIndexSnapshots: async () => ({
          baselineDir: join(canonicalSnapshotRoot, "baseline"),
          targetDir: join(canonicalSnapshotRoot, "target"),
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
          cleanup: async () => {
            await rename(canonicalSnapshotRoot, movedSnapshotRoot);
            await symlink(movedSnapshotRoot, canonicalSnapshotRoot, "dir");
            throw new Error("sensitive cleanup identity failure");
          },
        }),
        dispatch: async () => [
          {
            result: passing,
            policy: Object.freeze({ ...cleanupConfig.checks.formatting }),
          },
          {
            result: blocking,
            policy: Object.freeze({ ...cleanupConfig.checks.lint }),
          },
        ],
      });

      const report = await runScan({
        repositoryRoot: "/repo",
        dependencies: deps,
      });

      expect(report).toMatchObject({
        outcome: "incomplete",
        exitCode: 2,
        summary: { passed: 1, failed: 1, incomplete: 1 },
      });
      expect(report.checks.map(({ checkId }) => checkId)).toEqual([
        "formatting",
        "lint",
        "zedbee",
      ]);
      expect(report.checks.at(-1)?.error).toEqual({
        code: "SNAPSHOT_CLEANUP_FAILED",
        message:
          "Zedbee could not remove its temporary scan files or safely identify the remaining directory.",
        remediation:
          "Inspect the OS temporary directory for zedbee-snapshot-* and zedbee-selection-* directories and remove stale Zedbee scan files, then verify temporary-directory permissions or locks. A persistent filesystem or path-identity problem can cause later cleanups to fail and leave additional scan files.",
      });
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain("sensitive cleanup identity failure");
      expect(serialized).not.toContain(canonicalSnapshotRoot);
      expect(serialized).not.toContain(movedSnapshotRoot);
    },
  );

  it
    .runIf(process.platform !== "win32")
    .each(["validated", "unreportable"] as const)(
    "reports construction and %s construction-cleanup failures together",
    async (pathMode) => {
      const rawFailure = `RAW-CONSTRUCTION-${pathMode} /private/unsafe/path`;
      const created = await mkdtemp(
        join(tmpdir(), "zedbee-snapshot-run-scan-"),
      );
      const snapshotRoot = await validateSnapshotPath(await realpath(created));
      onTestFinished(async () => {
        await rm(snapshotRoot, { recursive: true, force: true });
      });
      const deps = dependencies([], {
        buildIndexSnapshots: async () => {
          throw new SnapshotConstructionCleanupError(
            new SnapshotError("SNAPSHOT_CONSTRUCTION_FAILED", rawFailure),
            pathMode === "validated" ? snapshotRoot : undefined,
          );
        },
      });

      const report = await runScan({
        repositoryRoot: "/repo",
        dependencies: deps,
      });

      expect(report).toMatchObject({
        outcome: "incomplete",
        exitCode: 2,
        changedFileCount: 1,
        summary: { incomplete: 2 },
      });
      expect(report.checks.map(({ error }) => error?.code)).toEqual([
        "SNAPSHOT_CONSTRUCTION_FAILED",
        "SNAPSHOT_CLEANUP_FAILED",
      ]);
      if (pathMode === "validated") {
        expect(report.checks[1]?.error?.temporaryPath).toBe(snapshotRoot);
      } else {
        expect(report.checks[1]?.error).not.toHaveProperty("temporaryPath");
      }
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain(rawFailure);
      expect(serialized).not.toContain("/private/unsafe/path");
      if (pathMode === "unreportable") {
        expect(serialized).not.toContain(snapshotRoot);
      }
    },
  );

  it("rejects with the abort reason when cancellation occurs during failed cleanup", async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const abortReason = new DOMException("scan cancelled", "AbortError");
    const deps = dependencies(calls, {
      buildIndexSnapshots: async () => ({
        baselineDir: "/tmp/baseline",
        targetDir: "/tmp/target",
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => {
          controller.abort(abortReason);
          throw new Error("sensitive cleanup failure");
        },
      }),
    });

    await expect(
      runScan({
        repositoryRoot: "/repo",
        signal: controller.signal,
        dependencies: deps,
      }),
    ).rejects.toBe(abortReason);
  });

  it("rejects with the abort reason when cancellation occurs during successful cleanup", async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const abortReason = new DOMException(
      "cleanup completed after cancellation",
      "AbortError",
    );
    const deps = dependencies(calls, {
      buildIndexSnapshots: async () => ({
        baselineDir: "/tmp/baseline",
        targetDir: "/tmp/target",
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => {
          controller.abort(abortReason);
        },
      }),
    });

    await expect(
      runScan({
        repositoryRoot: "/repo",
        signal: controller.signal,
        dependencies: deps,
      }),
    ).rejects.toBe(abortReason);
  });

  it.each(["dispatch", "policy"] as const)(
    "cleans snapshots when %s fails",
    async (failurePoint) => {
      const calls: string[] = [];
      const deps = dependencies(calls, {
        ...(failurePoint === "dispatch"
          ? {
              dispatch: async () => {
                calls.push("dispatch checks");
                throw new Error("sensitive adapter failure");
              },
            }
          : {
              evaluate: () => {
                calls.push("evaluate policy");
                throw new Error("sensitive policy failure");
              },
            }),
      });

      const report = await runScan({
        repositoryRoot: "/repo",
        dependencies: deps,
      });

      expect(calls.at(-1)).toBe("clean snapshots");
      const expectedFailure =
        failurePoint === "dispatch"
          ? {
              code: "CHECK_DISPATCH_FAILED",
              message: "Zedbee could not dispatch the configured checks.",
            }
          : {
              code: "POLICY_EVALUATION_FAILED",
              message: "Zedbee could not evaluate the scan policy.",
            };
      expect(report).toMatchObject({
        outcome: "incomplete",
        exitCode: 2,
        checks: [
          {
            checkId: "zedbee",
            status: "incomplete",
            error: expectedFailure,
          },
        ],
      });
      expect(JSON.stringify(report)).not.toContain("sensitive");
    },
  );

  it("propagates an abort even when snapshot cleanup also fails", async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const deps = dependencies(calls, {
      buildIndexSnapshots: async () => ({
        baselineDir: "/tmp/baseline",
        targetDir: "/tmp/target",
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => {
          calls.push("clean snapshots");
          throw new Error("sensitive cleanup failure");
        },
      }),
      dispatch: async () => {
        calls.push("dispatch checks");
        controller.abort();
        throw new Error("aborted");
      },
    });

    await expect(
      runScan({
        repositoryRoot: "/repo",
        signal: controller.signal,
        dependencies: deps,
      }),
    ).rejects.toThrow("aborted");
    expect(calls.at(-1)).toBe("clean snapshots");
  });
});
