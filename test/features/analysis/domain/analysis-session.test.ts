import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { evaluatePolicy } from "../../../../src/features/analysis/domain/policy.js";
import { buildFixPlan } from "../../../../src/features/fix/domain/build-plan.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { withAnalysisSession } from "../../../../src/features/analysis/domain/analysis-session.js";
import {
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES as defaults,
  type AnalysisSessionDependencies,
} from "../../../../src/features/analysis/domain/dependencies.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { activeAnalyzerExecutionSession } from "../../../../src/features/check-workers/data/session.js";
import type { ScanEvent } from "../../../../src/features/check-engine/domain/dispatch/events.js";
import {
  configuration,
  repositoryFixture,
  fixDependencies,
  consumers,
  analyze,
} from "./analysis-session-fixture.js";

describe("shared analysis session", () => {
  it("does not emit the reference for non-TypeScript changes", async () => {
    const repo = await repositoryFixture();
    await repo.git(["reset", "--", "value.ts"]);
    await repo.write("notes.txt", "changed\n");
    await repo.git(["add", "--", "notes.txt"]);
    const events: ScanEvent[] = [];
    await runScan({
      repositoryRoot: repo.root,
      cache: false,
      showColdScanReference: true,
      onEvent: (event) => events.push(event),
    });
    expect(events.some((event) => event.type === "scan-cold-reference")).toBe(
      false,
    );
  });

  it("emits a measured TypeScript reference before snapshot construction", async () => {
    const repo = await repositoryFixture();
    await repo.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        ...configuration,
        checks: { ...configuration.checks, types: "error" },
      }),
    );
    await repo.write("tsconfig.json", "{}\n");
    for (let i = 0; i < 8; i++) await repo.write(`extra${i}.txt`, "fixture\n");
    await repo.git(["add", "."]);
    const events: ScanEvent[] = [];
    await runScan({
      repositoryRoot: repo.root,
      cache: false,
      showColdScanReference: true,
      onEvent: (event) => events.push(event),
    });
    const reference = events.findIndex(
      (event) => event.type === "scan-cold-reference",
    );
    const snapshot = events.findIndex(
      (event) =>
        event.type === "scan-phase" && event.phase === "snapshot-construction",
    );
    expect(reference).toBeGreaterThanOrEqual(0);
    expect(snapshot).toBeGreaterThan(reference);
  });

  it.each(["configuration", "metadata", "snapshots"])(
    "keeps one selected comparison when HEAD/index change after %s",
    async (point) => {
      const repo = await repositoryFixture();
      async function mutate() {
        await repo.write(
          "value.ts",
          "export const value = 99;\nexport const later = 1;\n",
        );
        await repo.commitAll("concurrent agent commit");
        await repo.write(
          "value.ts",
          "export const value = 99;\nexport const later = 2;\n",
        );
        await repo.git(["add", "value.ts"]);
      }
      let selected = "";
      const outcome = await withAnalysisSession(
        {
          repositoryRoot: repo.root,
          dependencies: {
            ...defaults,
            async loadIndexConfig(...parameters) {
              const config = await defaults.loadIndexConfig(...parameters);
              if (point === "configuration") await mutate();
              return config;
            },
            async discoverIndexChangeSet(...parameters) {
              const changes = await defaults.discoverIndexChangeSet!(
                ...parameters,
              );
              if (point === "metadata") await mutate();
              return changes;
            },
            async buildIndexSnapshots(...parameters) {
              const pair = await defaults.buildIndexSnapshots(...parameters);
              if (point === "snapshots") await mutate();
              return pair;
            },
            async dispatch(_adapters, context) {
              selected = await readFile(
                join(context.snapshots.targetDir, "value.ts"),
                "utf8",
              );
              expect(
                await readFile(
                  join(context.snapshots.baselineDir, "value.ts"),
                  "utf8",
                ),
              ).toBe("export const value = 1;\n");
              expect(
                context.changeSet.files.get("value.ts")?.addedRanges,
              ).toEqual([{ start: 1, end: 1 }]);
              return [];
            },
          },
        },
        async () => null,
      );
      expect(outcome.completed, JSON.stringify(outcome)).toBe(true);
      expect(selected).toBe("export const value = 2;\n");
    },
  );

  it("announces preparation before awaiting each operation, including source capture and cleanup", async () => {
    const repository = await repositoryFixture();
    const local = createLocalAnalyzerExecutor();
    const order: string[] = [];
    const observed: ScanEvent[] = [];
    let tick = 0;
    try {
      const outcome = await withAnalysisSession(
        {
          repositoryRoot: repository.root,
          onEvent(event) {
            observed.push(event);
            if (event.type === "scan-phase") order.push(event.phase);
          },
          executor: {
            async openSession(options) {
              order.push("capture");
              return local.openSession(options);
            },
            close: () => local.close(),
          },
          dependencies: {
            ...defaults,
            clock: () => tick++,
            async loadIndexConfig(...args) {
              order.push("config");
              return defaults.loadIndexConfig(...args);
            },
            async discoverIndexChangeSet(...args) {
              order.push("discover");
              return defaults.discoverIndexChangeSet!(...args);
            },
            async buildIndexSnapshots(...args) {
              order.push("snapshots");
              const pair = await defaults.buildIndexSnapshots(...args);
              return {
                ...pair,
                async cleanup() {
                  order.push("remove snapshots");
                  await pair.cleanup();
                },
              };
            },
            async addIndexLineRanges(...args) {
              order.push("ranges");
              return defaults.addIndexLineRanges!(...args);
            },
            async inspectRepository(...args) {
              order.push("inspect");
              return defaults.inspectRepository(...args);
            },
            async dispatch() {
              order.push("checks");
              return [];
            },
          },
        },
        async () => {
          order.push("consume");
          return 42;
        },
      );
      expect(outcome.completed).toBe(true);
      expect(order).toEqual([
        "configuration",
        "config",
        "change-discovery",
        "discover",
        "snapshot-construction",
        "snapshots",
        "change-discovery",
        "ranges",
        "project-inspection",
        "inspect",
        "inspect",
        "source-capture",
        "capture",
        "dispatch",
        "checks",
        "policy-evaluation",
        "consume",
        "cleanup",
        "remove snapshots",
      ]);
      expect(observed.map(({ timestamp }) => timestamp)).toEqual(
        observed.map((_, index) => index),
      );
    } finally {
      await local.close();
    }
  });

  it("keeps a failing progress observer from changing the scan outcome or cleanup", async () => {
    const repository = await repositoryFixture();
    let cleaned = false;
    const outcome = await withAnalysisSession(
      {
        repositoryRoot: repository.root,
        onEvent() {
          throw new Error("display unavailable");
        },
        dependencies: {
          ...defaults,
          async buildIndexSnapshots(...args) {
            const pair = await defaults.buildIndexSnapshots(...args);
            return {
              ...pair,
              async cleanup() {
                await pair.cleanup();
                cleaned = true;
              },
            };
          },
          dispatch: async () => [],
        },
      },
      async () => 42,
    );
    expect(outcome).toMatchObject({ completed: true, value: 42 });
    expect(cleaned).toBe(true);
  });

  it("scopes each API scan and fix preview to a fresh caller-owned execution session", async () => {
    const repository = await repositoryFixture();
    const executor = createLocalAnalyzerExecutor();
    const sessions = new Set<unknown>();
    const dispatch: typeof dispatchChecks = async () => {
      expect(activeAnalyzerExecutionSession()).toBeDefined();
      sessions.add(activeAnalyzerExecutionSession());
      return [];
    };
    try {
      await runScan({
        repositoryRoot: repository.root,
        executor,
        cache: false,
        dependencies: {
          ...defaults,
          dispatch,
          evaluate: evaluatePolicy,
          now: () => new Date(),
        },
      });
      await buildFixPlan({
        repositoryRoot: repository.root,
        executor,
        dependencies: fixDependencies({ ...defaults, dispatch }),
      });
      expect(sessions.size).toBe(2);
      expect(activeAnalyzerExecutionSession()).toBeUndefined();
      const next = await executor.openSession();
      await next.close();
    } finally {
      await executor.close();
    }
  });

  it.each(consumers)(
    "%s trusts index configuration and passes the same signal through safe preparation",
    async (consumer) => {
      const repository = await repositoryFixture();
      await repository.write(
        ".zedbeerc.jsonc",
        JSON.stringify({
          ...configuration,
          checks: { ...configuration.checks, lint: "off" },
        }),
      );
      const controller = new AbortController();
      const signals: (AbortSignal | undefined)[] = [];
      const order: string[] = [];
      let enabled: string | undefined;
      const dependencies: AnalysisSessionDependencies = {
        ...defaults,
        discoverIndexChangeSet: async (git, signal) => {
          signals.push(signal);
          order.push("discovery");
          return defaults.discoverIndexChangeSet!(git, signal);
        },
        buildIndexSnapshots: async (root, git, signal) => {
          signals.push(signal);
          order.push("snapshot");
          const pair = await defaults.buildIndexSnapshots(root, git, signal);
          return {
            ...pair,
            cleanup: async () => {
              order.push("cleanup");
              await pair.cleanup();
            },
          };
        },
        addIndexLineRanges: async (git, changes, excluded, options) => {
          signals.push(options?.signal);
          order.push("ranges");
          return defaults.addIndexLineRanges!(git, changes, excluded, options);
        },
        dispatch: async (_adapters, context) => {
          signals.push(context.signal);
          order.push("dispatch");
          enabled = context.config.checks.lint.severity;
          return [];
        },
      };
      await analyze(consumer, repository.root, dependencies, controller.signal);
      expect(enabled).toBe("error");
      expect(signals).toEqual([
        controller.signal,
        controller.signal,
        controller.signal,
        controller.signal,
      ]);
      expect(order).toEqual([
        "discovery",
        "snapshot",
        "ranges",
        "dispatch",
        "cleanup",
      ]);
    },
  );

  it.each(consumers)(
    "%s excludes unsupported target inputs before diff and restores all text lines after a binary baseline",
    async (consumer) => {
      const repository = await repositoryFixture();
      await repository.write("value.ts", "binary\0baseline");
      await repository.commitAll("binary baseline");
      await repository.write(
        "value.ts",
        "export const first = 1;\nexport const second = 2;\n",
      );
      await repository.write("excluded.ts", "binary\0target");
      await repository.git(["add", "--all"]);
      let ranges: unknown;
      let exclusions: string[] = [];
      await analyze(consumer, repository.root, {
        ...defaults,
        addIndexLineRanges: async (git, changes, excluded, options) => {
          exclusions = [...excluded!].sort();
          return defaults.addIndexLineRanges!(git, changes, excluded, options);
        },
        dispatch: async (_adapters, context) => {
          ranges = context.changeSet.files.get("value.ts")?.addedRanges;
          return [];
        },
      });
      expect(exclusions).toEqual(["excluded.ts", "value.ts"]);
      expect(ranges).toEqual([{ start: 1, end: 2 }]);
    },
  );

  // Creating Git entries does not avoid the OS privilege needed when snapshots
  // materialize file symlinks. Keep binary recovery covered on normal Windows.
  it.runIf(process.platform !== "win32").each(consumers)(
    "%s excludes materialized symbolic-link targets before line diff",
    async (consumer) => {
      const repository = await repositoryFixture();
      await repository.write(".link-target", "value.ts");
      const linkBlob = await repository.git([
        "hash-object",
        "-w",
        "--",
        ".link-target",
      ]);
      expect(linkBlob.exitCode).toBe(0);
      const staged = await repository.git([
        "update-index",
        "--add",
        "--cacheinfo",
        "120000",
        linkBlob.stdout.trim(),
        "link.ts",
      ]);
      expect(staged.exitCode).toBe(0);
      let exclusions: string[] = [];
      await analyze(consumer, repository.root, {
        ...defaults,
        addIndexLineRanges: async (git, changes, excluded, options) => {
          exclusions = [...excluded!].sort();
          return defaults.addIndexLineRanges!(git, changes, excluded, options);
        },
        dispatch: async () => [],
      });
      expect(exclusions).toEqual(["link.ts"]);
    },
  );

  it.each(consumers)(
    "%s refuses enabled unsupported input before line ranges or dispatch",
    async (consumer) => {
      const repository = await repositoryFixture();
      await repository.write("value.ts", "binary\0target");
      await repository.git(["add", "--", "value.ts"]);
      const order: string[] = [];
      const pending = analyze(consumer, repository.root, {
        ...defaults,
        buildIndexSnapshots: async (root, git, signal) => {
          const pair = await defaults.buildIndexSnapshots(root, git, signal);
          return {
            ...pair,
            cleanup: async () => {
              order.push("cleanup");
              await pair.cleanup();
            },
          };
        },
        addIndexLineRanges: async () => {
          order.push("ranges");
          throw new Error("unexpected ranges");
        },
        dispatch: async () => {
          order.push("dispatch");
          return [];
        },
      });
      if (consumer === "scan") {
        const report = await pending;
        expect(report).toHaveProperty("outcome", "incomplete");
        expect(report).toHaveProperty(
          "checks.0.error.code",
          "UNSUPPORTED_BINARY_INPUT",
        );
      } else {
        await expect(pending).rejects.toMatchObject({
          reasons: [{ code: "UNSUPPORTED_BINARY_INPUT" }],
        });
      }
      expect(order).toEqual(["cleanup"]);
    },
  );

  it("uses a fresh index session for each fix preview even after a base scan", async () => {
    const repository = await repositoryFixture();
    await repository.commitAll("committed target");
    const target = (await repository.git(["rev-parse", "HEAD"])).stdout.trim();
    await repository.write("value.ts", "export const value = 3;\n");
    await repository.git(["add", "--", "value.ts"]);
    const sources: string[] = [];
    const dispatch: typeof dispatchChecks = async (_adapters, context) => {
      sources.push(context.snapshots.targetRef);
      return [];
    };
    await runScan({
      repositoryRoot: repository.root,
      baseRef: "HEAD~1",
      cache: false,
      dependencies: {
        ...defaults,
        dispatch,
        evaluate: evaluatePolicy,
        now: () => new Date(),
      },
    });
    await analyze("fix", repository.root, { ...defaults, dispatch });
    await repository.git(["reset", "--", "value.ts"]);
    const empty = await analyze("fix", repository.root, {
      ...defaults,
      dispatch,
    });
    expect(sources).toEqual([target, "index"]);
    expect(empty).toHaveProperty("publicPlan.summary.fixes", 0);
    expect(empty).toHaveProperty("publicPlan.target", "index");
  });
});
