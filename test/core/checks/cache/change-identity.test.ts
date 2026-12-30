import * as crypto from "node:crypto";
import * as filePolicy from "../../../../src/core/configuration/file-policy.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ObservationCache } from "../../../../src/core/checks/cache/store.js";
import type {
  CheckAdapter,
  CheckObservationSet,
} from "../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import {
  contextFor,
  adapter,
  adapterFor,
  unchanged,
  changed,
} from "./key-fixture.js";

// Count real filesystem work without replacing reads or registry validation.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createHash: vi.fn((...args: Parameters<typeof actual.createHash>) => {
      const hash = actual.createHash(...args);
      vi.spyOn(hash, "update");
      return hash;
    }),
  };
});

vi.mock(
  "../../../../src/core/configuration/file-policy.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../src/core/configuration/file-policy.js")
      >();
    return {
      ...actual,
      createFilePolicyResolver: vi.fn(actual.createFilePolicyResolver),
    };
  },
);

beforeEach(() => vi.clearAllMocks());

describe("observation cache keys", () => {
  it("hits only for the same source mode and exact revision comparison", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("src/value.ts", "export const value = 1;\n");
    const values = new Map<string, CheckObservationSet>();
    const cache: ObservationCache = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value);
      },
    };
    let collections = 0;
    const countingAdapter: CheckAdapter = {
      ...adapter,
      collect: async (context) => {
        collections += 1;
        return adapter.collect(context);
      },
    };
    const indexContext = contextFor(fixture.root, "^19.0.0");
    const baseContext = {
      ...indexContext,
      snapshots: {
        ...indexContext.snapshots,
        baselineRef: "a".repeat(40),
        targetRef: "b".repeat(40),
      },
    };
    const otherRevisionContext = {
      ...baseContext,
      snapshots: {
        ...baseContext.snapshots,
        targetRef: "c".repeat(40),
      },
    };

    await dispatchChecks([countingAdapter], indexContext, { cache });
    await dispatchChecks([countingAdapter], indexContext, { cache });
    expect(collections).toBe(1);
    await dispatchChecks([countingAdapter], baseContext, { cache });
    expect(collections).toBe(2);
    await dispatchChecks([countingAdapter], baseContext, { cache });
    expect(collections).toBe(2);
    await dispatchChecks([countingAdapter], otherRevisionContext, { cache });
    expect(collections).toBe(3);
  });

  it("canonicalizes the full changeset once for many dispatched workspace targets, including cache hits", async () => {
    const fixture = await createInspectionFixture();
    const roots = Array.from({ length: 80 }, (_, index) => `packages/${index}`);
    const paths = roots.map((root) => `${root}/value.ts`);
    const context = contextFor(fixture.root, "^19.0.0", undefined, paths);
    const workspaces = roots.map((root) => ({
      ...context.targetInspection.workspaces[0]!,
      relativeRoot: root,
      manifestPath: `${root}/package.json`,
      sourceFiles: [`${root}/value.ts`],
    }));
    context.baselineInspection = { ...context.baselineInspection, workspaces };
    context.targetInspection = { ...context.targetInspection, workspaces };
    const collect = vi.fn(adapter.collect);
    const manyTargets: CheckAdapter = {
      ...adapter,
      inspect: async () => ({
        applies: true,
        executionClass: "lightweight",
        requiresBaseline: false,
        targets: roots.map((root) => ({
          id: root,
          kind: "workspace",
          relativeRoot: root,
        })),
      }),
      collect,
    };
    const values = new Map<string, CheckObservationSet>();
    const cache: ObservationCache = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value);
      },
    };
    for (let run = 0; run < 2; run++) {
      vi.clearAllMocks();
      const results = await dispatchChecks([manyTargets], context, {
        cache,
        cacheEngineIdentity: () => "test-engine",
      });
      expect(results).toHaveLength(roots.length);
      expect(results.every(({ result }) => result.status === "completed")).toBe(
        true,
      );
      expect(collect).toHaveBeenCalledTimes(run === 0 ? roots.length : 0);
      const metadataRecords = vi
        .mocked(crypto.createHash)
        .mock.results.flatMap((result) =>
          result.type === "return"
            ? vi.mocked(result.value.update).mock.calls
            : [],
        )
        .reduce(
          (count, [data]) =>
            count + (String(data).match(/"addedRanges":/gu)?.length ?? 0),
          0,
        );
      expect(metadataRecords).toBe(paths.length);
      expect(filePolicy.createFilePolicyResolver).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    "disabled",
    "identity-only",
    "missing-engine",
    "secrets",
    "vulnerabilities",
  ] as const)(
    "does no cache fingerprint work when caching is %s",
    async (eligibility) => {
      const fixture = await createInspectionFixture();
      const checkId =
        eligibility === "secrets" || eligibility === "vulnerabilities"
          ? eligibility
          : "cyclomaticComplexity";
      const config = resolveConfig({
        schemaVersion: 2,
        checks: { [checkId]: { severity: "error", when: "always" } },
      });
      const context = contextFor(fixture.root, "^19.0.0", config);
      const collect = vi.fn(adapterFor(checkId).collect);
      const cache = {
        get: vi.fn(async () => undefined),
        set: vi.fn(async () => {}),
      };
      const options =
        eligibility === "disabled"
          ? {}
          : eligibility === "identity-only"
            ? { cacheEngineIdentity: () => "test-engine" }
            : {
                cache,
                cacheEngineIdentity: () =>
                  eligibility === "missing-engine" ? undefined : "test-engine",
              };
      vi.clearAllMocks();
      const results = await dispatchChecks(
        [{ ...adapterFor(checkId), collect }],
        context,
        options,
      );
      expect(results).toHaveLength(1);
      expect(results[0]?.result.status).toBe("completed");
      expect(collect).toHaveBeenCalledTimes(1);
      expect(filePolicy.createFilePolicyResolver).not.toHaveBeenCalled();
      expect(crypto.createHash).not.toHaveBeenCalled();
      expect(cache.get).not.toHaveBeenCalled();
    },
  );

  it("invalidates dispatch cache entries for status, ranges, renames, and mode-only changes", async () => {
    const fixture = await createInspectionFixture();
    const context = contextFor(fixture.root, "^19.0.0");
    const variants = [
      changed({
        path: "src/value.ts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      }),
      changed({
        path: "src/value.ts",
        status: "modified",
        addedRanges: [{ start: 2, end: 2 }],
      }),
      changed({
        path: "src/value.ts",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      }),
      changed({
        path: "src/value.ts",
        previousPath: "old/value.ts",
        status: "renamed",
        addedRanges: [{ start: 1, end: 1 }],
      }),
      changed({
        path: "src/value.ts",
        previousPath: "older/value.ts",
        status: "renamed",
        addedRanges: [{ start: 1, end: 1 }],
      }),
      changed({ path: "src/value.ts", status: "modified", addedRanges: [] }),
      unchanged,
    ];
    const values = new Map<string, CheckObservationSet>();
    const cache: ObservationCache = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value);
      },
    };
    const collect = vi.fn(adapter.collect);
    // Always schedule so mode-only and empty changesets exercise the cache key.
    const config = resolveConfig({
      schemaVersion: 2,
      checks: { cyclomaticComplexity: { when: "always" } },
    });
    for (const changeSet of [...variants, ...variants]) {
      const [result] = await dispatchChecks(
        [{ ...adapter, collect }],
        {
          ...context,
          config,
          changeSet,
          policyForFile: testFilePolicyResolver(config),
        },
        { cache, cacheEngineIdentity: () => "test-engine" },
      );
      expect(result?.result.status).toBe("completed");
    }
    expect(collect).toHaveBeenCalledTimes(variants.length);
    expect(values.size).toBe(variants.length);
  });

  it("reuses dispatch entries across changeset insertion and range ordering", async () => {
    const fixture = await createInspectionFixture();
    const context = contextFor(fixture.root, "^19.0.0");
    const first = {
      path: "src/value.ts",
      status: "modified" as const,
      addedRanges: [
        { start: 1, end: 2 },
        { start: 5, end: 6 },
      ],
    };
    const second = {
      path: "other.ts",
      status: "deleted" as const,
      addedRanges: [],
    };
    const values = new Map<string, CheckObservationSet>();
    const cache: ObservationCache = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value);
      },
    };
    const collect = vi.fn(adapter.collect);
    for (const changeSet of [
      changed(first, second),
      changed(second, {
        ...first,
        addedRanges: [...first.addedRanges].reverse(),
      }),
    ]) {
      const [result] = await dispatchChecks(
        [{ ...adapter, collect }],
        { ...context, changeSet },
        { cache, cacheEngineIdentity: () => "test-engine" },
      );
      expect(result?.result.status).toBe("completed");
    }
    expect(collect).toHaveBeenCalledTimes(1);
    expect(values.size).toBe(1);
  });

  it("uses target rename policy for cache invalidation and ignores unrelated overrides", async () => {
    const fixture = await createInspectionFixture();
    const changeSet = changed({
      path: "src/value.ts",
      previousPath: "old/value.ts",
      status: "renamed",
      addedRanges: [{ start: 1, end: 1 }],
    });
    const values = new Map<string, CheckObservationSet>();
    const cache: ObservationCache = {
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value);
      },
    };
    const collect = vi.fn(adapter.collect);
    const run = async (files: string[], max: number) => {
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "fast",
        overrides: [{ files, checks: { cyclomaticComplexity: { max } } }],
      });
      const context = contextFor(fixture.root, "^19.0.0", config);
      context.changeSet = changeSet;
      context.baselineInspection = {
        ...context.baselineInspection,
        workspaces: context.baselineInspection.workspaces.map((workspace) => ({
          ...workspace,
          sourceFiles: ["old/value.ts"],
        })),
      };
      const [result] = await dispatchChecks(
        [{ ...adapter, collect }],
        context,
        { cache, cacheEngineIdentity: () => "test-engine" },
      );
      expect(result?.result.status).toBe("completed");
    };
    await run(["old/**"], 10);
    await run(["old/**"], 15);
    expect(collect).toHaveBeenCalledTimes(1);
    await run(["src/**"], 10);
    expect(collect).toHaveBeenCalledTimes(2);
    await run(["src/**"], 15);
    expect(collect).toHaveBeenCalledTimes(3);
    await run(["src/**"], 10);
    expect(collect).toHaveBeenCalledTimes(3);
  });
});
