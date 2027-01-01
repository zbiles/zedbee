import { access } from "node:fs/promises";
import { describe, expect, it, onTestFinished } from "vitest";
import type { CheckAdapter } from "../../../../src/core/checks/contract/adapter.js";
import { ServiceUnavailableError } from "../../../../src/core/platform/service-unavailable.js";
import { evaluatePolicy } from "../../../../src/features/analysis/domain/policy.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { withAnalysisSession } from "../../../../src/features/analysis/domain/analysis-session.js";
import { DEFAULT_ANALYSIS_SESSION_DEPENDENCIES as defaults } from "../../../../src/features/analysis/domain/dependencies.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import type { AnalyzerExecutor } from "../../../../src/features/check-workers/data/executor-types.js";
import {
  repositoryFixture,
  consumers,
  analyze,
} from "./analysis-session-fixture.js";

describe("shared analysis session", () => {
  it("does not strand a handed-off selection if report clock setup fails", async () => {
    const repo = await repositoryFixture();
    let captures = 0;
    let cleanups = 0;
    let now = 0;
    await expect(
      runScan({
        repositoryRoot: repo.root,
        merge: "auto",
        mergeEnvironment: {},
        cache: false,
        dependencies: {
          ...defaults,
          evaluate: evaluatePolicy,
          now() {
            if (++now === 2) throw new Error("clock failed");
            return new Date();
          },
          async captureIndexComparison(...parameters) {
            captures++;
            const selected = await defaults.captureIndexComparison!(
              ...parameters,
            );
            onTestFinished(selected.cleanup);
            return {
              ...selected,
              async cleanup() {
                cleanups++;
                await selected.cleanup();
              },
            };
          },
        },
      }),
    ).rejects.toThrow("clock failed");
    expect(cleanups).toBe(captures);
  });

  it.each([false, true])(
    "hands an auto-merge preflight's selection to analysis once (cleanup fails=%s)",
    async (cleanupFails) => {
      const repo = await repositoryFixture();
      let captures = 0;
      let cleanups = 0;
      const report = await runScan({
        repositoryRoot: repo.root,
        merge: "auto",
        mergeEnvironment: {},
        cache: false,
        dependencies: {
          ...defaults,
          evaluate: evaluatePolicy,
          now: () => new Date(),
          dispatch: async () => [],
          async captureIndexComparison(...parameters) {
            captures++;
            const selected = await defaults.captureIndexComparison!(
              ...parameters,
            );
            return {
              ...selected,
              async cleanup() {
                cleanups++;
                await selected.cleanup();
                if (cleanupFails) throw new Error("private raw cleanup detail");
              },
            };
          },
        },
      });
      expect(report.outcome).toBe(cleanupFails ? "incomplete" : "pass");
      expect(captures).toBe(1);
      expect(cleanups).toBe(1);
      expect(report.changedFileCount).toBe(1);
      if (cleanupFails)
        expect(report.checks.map((check) => check.error?.code)).toEqual([
          "SNAPSHOT_CLEANUP_FAILED",
        ]);
      expect(JSON.stringify(report)).not.toContain(
        "private raw cleanup detail",
      );
    },
  );

  it.each([false, true])(
    "cleans its private index and retains snapshot cleanup diagnosis (index cleanup fails=%s)",
    async (indexCleanupFails) => {
      const repo = await repositoryFixture();
      let selectedCleaned = false;
      const outcome = await withAnalysisSession(
        {
          repositoryRoot: repo.root,
          dependencies: {
            ...defaults,
            async captureIndexComparison(...parameters) {
              const selected = await defaults.captureIndexComparison!(
                ...parameters,
              );
              return {
                ...selected,
                async cleanup() {
                  await selected.cleanup();
                  selectedCleaned = true;
                  if (indexCleanupFails)
                    throw new Error("index cleanup failed");
                },
              };
            },
            async buildIndexSnapshots(...parameters) {
              const pair = await defaults.buildIndexSnapshots(...parameters);
              onTestFinished(pair.cleanup);
              return {
                ...pair,
                async cleanup() {
                  throw new Error("cleanup failed");
                },
              };
            },
            dispatch: async () => [],
          },
        },
        async () => null,
      );
      expect(outcome.cleanupFailure).toBeDefined();
      expect(outcome.cleanupFailure?.temporaryPath).toBeDefined();
      expect(selectedCleaned).toBe(true);
    },
  );

  it.each([false, true])(
    "prepares only after successful snapshots and inspection (snapshot fails: %s)",
    async (fails) => {
      const repository = await repositoryFixture();
      const local = createLocalAnalyzerExecutor();
      const order: string[] = [];
      const executor = {
        prepare() {
          order.push("prepare");
        },
        openSession: async (
          options: Parameters<typeof local.openSession>[0],
        ) => {
          order.push("open");
          return local.openSession(options);
        },
        close: () => local.close(),
      };
      try {
        const outcome = await withAnalysisSession(
          {
            repositoryRoot: repository.root,
            executor,
            dependencies: {
              ...defaults,
              buildIndexSnapshots: async (...args) => {
                order.push("snapshot");
                if (fails) throw new Error("snapshot failed");
                return defaults.buildIndexSnapshots(...args);
              },
              inspectRepository: async (...args) => {
                order.push("inspection");
                return defaults.inspectRepository(...args);
              },
              dispatch: async () => [],
            },
          },
          async () => 42,
        );
        expect(outcome.completed).toBe(!fails);
        expect(order).toEqual(
          fails
            ? ["snapshot"]
            : ["snapshot", "inspection", "inspection", "prepare", "open"],
        );
      } finally {
        await local.close();
      }
    },
  );

  it.each([false, true])(
    "retains snapshots only when execution close is unproved (%s)",
    async (failClose) => {
      const repository = await repositoryFixture();
      const local = createLocalAnalyzerExecutor();
      let pair:
        Awaited<ReturnType<typeof defaults.buildIndexSnapshots>> | undefined;
      let release: (() => Promise<void>) | undefined;
      const executor: AnalyzerExecutor = {
        async openSession(options) {
          const session = await local.openSession(options);
          release = () => session.close();
          return {
            run: session.run.bind(session),
            async close() {
              if (failClose) throw new Error("private native cleanup failure");
              await session.close();
            },
          };
        },
        close: () => local.close(),
      };
      try {
        const outcome = await withAnalysisSession(
          {
            repositoryRoot: repository.root,
            executor,
            dependencies: {
              ...defaults,
              buildIndexSnapshots: async (...args) =>
                (pair = await defaults.buildIndexSnapshots(...args)),
              dispatch: async () => [],
            },
          },
          async () => 42,
        );
        expect(outcome.cleanupFailure !== undefined).toBe(failClose);
        expect(JSON.stringify(outcome.cleanupFailure ?? {})).not.toContain(
          "private native",
        );
        if (failClose)
          await expect(access(pair!.targetDir)).resolves.toBeUndefined();
        else await expect(access(pair!.targetDir)).rejects.toThrow();
        // The scan closes only its session: this caller-owned executor is reusable.
        const next = await local.openSession();
        await next.close();
      } finally {
        await release?.();
        await local.close();
        await pair?.cleanup();
      }
    },
  );

  it.each(consumers)(
    "%s waits for a cancelled analyzer to stop before removing its snapshot",
    async (consumer) => {
      const repository = await repositoryFixture();
      const controller = new AbortController();
      const order: string[] = [];
      let startedResolve!: () => void;
      const started = new Promise<void>((resolve) => {
        startedResolve = resolve;
      });
      let stopResolve!: () => void;
      const stop = new Promise<void>((resolve) => {
        stopResolve = resolve;
      });
      const adapter: CheckAdapter = {
        id: "lint",
        output: "observations",
        inspect: async () => ({
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: true,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        }),
        collect: async (context) => {
          startedResolve();
          await stop;
          await access(context.snapshots.targetDir);
          order.push("worker-stopped");
          context.signal.throwIfAborted();
          return {
            checkId: "lint",
            target: context.target,
            baselineObservations: [],
            targetObservations: [],
          };
        },
      };
      const pending = analyze(
        consumer,
        repository.root,
        {
          ...defaults,
          adapters: [adapter],
          buildIndexSnapshots: async (root, git, signal) => {
            const pair = await defaults.buildIndexSnapshots(root, git, signal);
            return {
              ...pair,
              cleanup: async () => {
                order.push("snapshot-cleaned");
                await pair.cleanup();
              },
            };
          },
        },
        controller.signal,
      );
      await started;
      controller.abort(new Error("cancelled"));
      expect(order).toEqual([]);
      stopResolve();
      await expect(pending).rejects.toThrow("cancelled");
      expect(order).toEqual(["worker-stopped", "snapshot-cleaned"]);
    },
  );

  it("keeps a callback failure and one cleanup diagnosis together", async () => {
    const repository = await repositoryFixture();
    const primary = new Error("private callback detail");
    let cleanups = 0;
    const outcome = await withAnalysisSession(
      {
        repositoryRoot: repository.root,
        dependencies: {
          ...defaults,
          dispatch: async () => [],
          buildIndexSnapshots: async (root, git, signal) => {
            const pair = await defaults.buildIndexSnapshots(root, git, signal);
            return {
              ...pair,
              cleanup: async () => {
                cleanups++;
                await pair.cleanup();
                throw new Error("private cleanup detail");
              },
            };
          },
        },
      },
      async () => {
        throw primary;
      },
    );
    expect(outcome.completed).toBe(false);
    if (outcome.completed) throw new Error("expected callback failure");
    expect(outcome.error).toBe(primary);
    expect(outcome.state.phase).toBe("policy-evaluation");
    expect(outcome.cleanupFailure).toBeDefined();
    expect(JSON.stringify(outcome.cleanupFailure)).not.toContain("private");
    expect(cleanups).toBe(1);
  });

  it.each([
    Object.freeze(new Error("private frozen cancellation")),
    "private primitive cancellation",
    new Error("private extensible cancellation"),
  ])(
    "retains cancellation identity or cause with safe cleanup metadata",
    async (reason) => {
      const repository = await repositoryFixture();
      const controller = new AbortController();
      const failure = await analyze(
        "scan",
        repository.root,
        {
          ...defaults,
          dispatch: async () => [],
          buildIndexSnapshots: async (root, git, signal) => {
            const pair = await defaults.buildIndexSnapshots(root, git, signal);
            return {
              ...pair,
              cleanup: async () => {
                await pair.cleanup();
                controller.abort(reason);
                throw new Error("private cleanup detail");
              },
            };
          },
        },
        controller.signal,
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      if (reason instanceof Error && Object.isExtensible(reason)) {
        expect(failure).toBe(reason);
        expect(failure).toHaveProperty(
          "cleanupFailure.primaryFailure.code",
          "POLICY_EVALUATION_FAILED",
        );
        expect(Object.keys(failure as Error)).not.toContain("cleanupFailure");
      } else {
        expect(failure).toHaveProperty("cause", reason);
      }
      expect(JSON.stringify(failure)).not.toContain("private");
    },
  );

  it("reports both dispatch and cleanup failures without raw causes", async () => {
    const repository = await repositoryFixture();
    const report = await runScan({
      repositoryRoot: repository.root,
      cache: false,
      dependencies: {
        ...defaults,
        evaluate: evaluatePolicy,
        now: () => new Date(),
        dispatch: async () => {
          throw new Error("private dispatch detail");
        },
        buildIndexSnapshots: async (root, git, signal) => {
          const pair = await defaults.buildIndexSnapshots(root, git, signal);
          return {
            ...pair,
            cleanup: async () => {
              await pair.cleanup();
              throw new Error("private cleanup detail");
            },
          };
        },
      },
    });
    expect(report.checks.map((check) => check.error?.code)).toEqual([
      "CHECK_DISPATCH_FAILED",
      "SNAPSHOT_CLEANUP_FAILED",
    ]);
    expect(report.exitCode).toBe(2);
    expect(JSON.stringify(report)).not.toContain("private");
  });

  it("removes its snapshots and says so when the service cannot start", async () => {
    const repository = await repositoryFixture();
    const snapshots: string[] = [];
    const executor: AnalyzerExecutor = {
      ready: () => Promise.reject(new ServiceUnavailableError()),
      openSession: () => Promise.reject(new Error("unreachable")),
      close: () => Promise.resolve(),
    };
    const report = await runScan({
      repositoryRoot: repository.root,
      cache: false,
      executor,
      dependencies: {
        ...defaults,
        evaluate: evaluatePolicy,
        now: () => new Date(),
        buildIndexSnapshots: async (root, git, signal) => {
          const pair = await defaults.buildIndexSnapshots(root, git, signal);
          snapshots.push(pair.targetDir);
          return pair;
        },
      },
    });
    const errors = report.checks.map(({ error }) => error);
    expect(errors.map((error) => error?.code)).toEqual([
      "CHECK_DISPATCH_FAILED",
    ]);
    expect(errors[0]?.message).toContain("background analyzer service");
    expect(errors[0]?.remediation).toContain("--no-service");
    expect(snapshots).toHaveLength(1);
    await expect(access(snapshots[0]!)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
