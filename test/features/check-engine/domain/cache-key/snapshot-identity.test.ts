import { Readable } from "node:stream";
import * as fs from "node:fs";
import * as crypto from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createObservationCacheKeyBuilder } from "../../../../../src/features/check-engine/domain/cache-key/key.js";
import type { ObservationCache } from "../../../../../src/core/checks/cache/store.js";
import type { CheckRunContext } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import {
  contextFor,
  adapter,
  adapterFor,
} from "../../../../core/checks/cache/key-fixture.js";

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
  "../../../../../src/core/configuration/file-policy.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../../src/core/configuration/file-policy.js")
      >();
    return {
      ...actual,
      createFilePolicyResolver: vi.fn(actual.createFilePolicyResolver),
    };
  },
);

beforeEach(() => vi.clearAllMocks());

describe("observation cache keys", () => {
  it("inventories and hashes each snapshot once across concurrent checks and workspaces", async () => {
    const [baseline, target] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    const roots = ["one", "two"];
    for (const fixture of [baseline, target]) {
      for (const root of roots) {
        await fixture.write(`${root}/value.ts`, "export const value = 1;\n");
      }
    }
    const config = resolveConfig({
      schemaVersion: 2,
      checks: {
        cyclomaticComplexity: { severity: "error" },
        readabilityComplexity: { severity: "error" },
      },
    });
    const context = contextFor(
      target.root,
      "^19.0.0",
      config,
      roots.map((root) => `${root}/value.ts`),
    );
    const workspaces = roots.map((root) => ({
      ...context.targetInspection.workspaces[0]!,
      relativeRoot: root,
      manifestPath: `${root}/package.json`,
      sourceFiles: [`${root}/value.ts`],
    }));
    const inputs: CheckRunContext = {
      ...context,
      snapshots: { ...context.snapshots, baselineDir: baseline.root },
      baselineInspection: {
        ...context.baselineInspection,
        snapshotRoot: baseline.root,
        workspaces,
      },
      targetInspection: { ...context.targetInspection, workspaces },
    };
    const checks = ["cyclomaticComplexity", "readabilityComplexity"].map(
      (id) => ({
        ...adapterFor(id),
        inspect: async () => ({
          applies: true as const,
          executionClass: "lightweight" as const,
          requiresBaseline: false,
          targets: roots.map((root) => ({
            id: root,
            kind: "workspace" as const,
            relativeRoot: root,
          })),
        }),
      }),
    );
    const keys: string[] = [];
    const streamReads = vi.mocked(fs.createReadStream);
    const inventories = vi.mocked(fsPromises.readdir);
    const results = await dispatchChecks(checks, inputs, {
      cache: {
        get: async (key) => {
          keys.push(key);
          return undefined;
        },
        set: async () => undefined,
      },
    });

    expect(results.map(({ result }) => result.status)).toEqual(
      Array(4).fill("completed"),
    );
    expect(new Set(keys).size).toBe(4);
    // Two files and three directories per snapshot, regardless of key count.
    expect(streamReads).toHaveBeenCalledTimes(4);
    expect(inventories).toHaveBeenCalledTimes(6);
  });

  it.each(["disabled", "uncacheable", "skipped"])(
    "does not inventory snapshots when caching is %s",
    async (mode) => {
      const fixture = await createInspectionFixture();
      await fixture.write("src/value.ts", "export const value = 1;\n");
      const streamReads = vi.mocked(fs.createReadStream);
      const inventories = vi.mocked(fsPromises.readdir);
      const cache: ObservationCache = {
        get: async () => {
          throw new Error("unexpected cache read");
        },
        set: async () => {
          throw new Error("unexpected cache write");
        },
      };
      const results = await dispatchChecks(
        [
          mode === "skipped"
            ? {
                ...adapter,
                inspect: async () => ({
                  applies: false as const,
                  reason: "No applicable source.",
                }),
              }
            : adapter,
        ],
        contextFor(fixture.root, "^19.0.0"),
        {
          ...(mode === "disabled" ? {} : { cache }),
          ...(mode === "uncacheable"
            ? { cacheEngineIdentity: () => undefined }
            : {}),
        },
      );

      expect(results[0]?.result.status).toBe(
        mode === "skipped" ? "skipped" : "completed",
      );
      expect(streamReads).not.toHaveBeenCalled();
      expect(inventories).not.toHaveBeenCalled();
    },
  );

  it("invalidates shared snapshot identities between dispatches at the same paths", async () => {
    const [baseline, target] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    await baseline.write("src/value.ts", "export const value = 1;\n");
    await target.write("src/value.ts", "export const value = 2;\n");
    const context = contextFor(target.root, "^19.0.0");
    const inputs = {
      ...context,
      snapshots: { ...context.snapshots, baselineDir: baseline.root },
    };
    const keys: string[] = [];
    const cache: ObservationCache = {
      get: async (key) => {
        keys.push(key);
        return undefined;
      },
      set: async () => undefined,
    };
    await dispatchChecks([adapter], inputs, { cache });
    await target.write("src/value.ts", "export const value = 3;\n");
    await dispatchChecks([adapter], inputs, { cache });
    await baseline.write("src/value.ts", "export const value = 0;\n");
    await dispatchChecks([adapter], inputs, { cache });

    expect(new Set(keys).size).toBe(3);
  });

  it("falls back for every check after unsafe snapshot inventory and recovers on the next dispatch", async () => {
    const [fixture, outside] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    await fixture.write("src/value.ts", "export const value = 1;\n");
    await outside.write("private.txt", "must not be read");
    await fixture.symlink(join(outside.root, "private.txt"), "escape.txt");
    const keys: string[] = [];
    const collected: string[] = [];
    const checks = ["cyclomaticComplexity", "readabilityComplexity"].map(
      (id) => ({
        ...adapter,
        id,
        collect: async (context: CheckRunContext) => {
          collected.push(id);
          return {
            checkId: id,
            target: context.target,
            baselineObservations: [],
            targetObservations: [],
          };
        },
      }),
    );
    const config = resolveConfig({
      schemaVersion: 2,
      checks: {
        cyclomaticComplexity: { severity: "error" },
        readabilityComplexity: { severity: "error" },
      },
    });
    const inputs = contextFor(fixture.root, "^19.0.0", config);
    const cache: ObservationCache = {
      get: async (key) => {
        keys.push(key);
        return undefined;
      },
      set: async () => undefined,
    };
    const streamReads = vi.mocked(fs.createReadStream);
    const results = await dispatchChecks(checks, inputs, { cache });

    expect(results.map(({ result }) => result.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(collected.sort()).toEqual([
      "cyclomaticComplexity",
      "readabilityComplexity",
    ]);
    expect(keys).toHaveLength(0);
    expect(streamReads).not.toHaveBeenCalled();
    await fsPromises.rm(join(fixture.root, "escape.txt"));
    await dispatchChecks(checks, inputs, { cache });
    expect(new Set(keys).size).toBe(2);
  });

  it("hashes canonical snapshot inventories once rather than once per target key", async () => {
    const fixture = await createInspectionFixture();
    for (let index = 0; index < 100; index++)
      await fixture.write(
        `src/function-${index}.ts`,
        `export const value = ${index};`,
      );
    const keyFor = createObservationCacheKeyBuilder(
      fixture.root,
      fixture.root,
      { mode: "index", baseline: "HEAD", target: "index" },
    );
    const input = {
      checkId: "lint",
      engineIdentity: "test",
      policy: { severity: "error" as const, when: "relevant" as const },
      checkTarget: { id: ".", kind: "repository" as const, relativeRoot: "." },
    };
    const first = await keyFor(input);
    vi.mocked(crypto.createHash).mockClear();
    const second = await keyFor({
      ...input,
      checkTarget: { ...input.checkTarget, id: "other" },
    });
    expect(second).not.toBe(first);
    const hashedBytes = vi
      .mocked(crypto.createHash)
      .mock.results.flatMap((result) =>
        result.type === "return"
          ? vi
              .mocked(result.value.update)
              .mock.calls.map(([data]) => Buffer.byteLength(data))
          : [],
      )
      .reduce((total, bytes) => total + bytes, 0);
    expect(hashedBytes).toBeLessThan(2048);
    expect(await keyFor(input)).toBe(first);
  });
});

it("waits for a live sibling hash after a cache read failure", async () => {
  const baseline = await createInspectionFixture();
  const target = await createInspectionFixture();
  await baseline.write("failed.ts", "before");
  await target.write("held.ts", "after");
  let announce!: () => void;
  const held = new Promise<void>((resolve) => {
    announce = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const streams = vi.mocked(fs.createReadStream);
  const previous = streams.getMockImplementation()!;
  const error = new Error("hash read failed");
  streams.mockImplementation((path) => {
    const source = async function* () {
      if (String(path).endsWith("failed.ts")) {
        await held;
        throw error;
      }
      announce();
      await gate;
      yield Buffer.from("after");
    };
    return Readable.from(source()) as fs.ReadStream;
  });
  try {
    const controller = new AbortController();
    const makeKey = createObservationCacheKeyBuilder(
      baseline.root,
      target.root,
      { mode: "index", baseline: "HEAD", target: "index" },
      controller.signal,
    );
    const outcome = makeKey({
      checkId: "lint",
      engineIdentity: "test",
      policy: { severity: "error", when: "relevant" },
      checkTarget: { id: ".", kind: "repository", relativeRoot: "." },
    });
    let settled = false;
    const result = outcome.catch((reason) => {
      settled = true;
      return reason;
    });
    await held;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    release();
    expect(await result).toBe(error);
  } finally {
    release();
    streams.mockImplementation(previous);
  }
});
