import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createObservationCacheKey,
  createObservationCacheKeyBuilder,
} from "../../../../../src/features/check-engine/domain/cache-key/key.js";
import type { ObservationCache } from "../../../../../src/core/checks/cache/store.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import {
  contextFor,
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
  it("uses versioned digest key bytes including source identity and symlinks", async () => {
    const [baseline, target] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    await baseline.write("value.txt", "alpha\n");
    await target.write("value.txt", "beta\n");
    await baseline.symlink("value.txt", "alias.txt");
    await target.symlink("value.txt", "alias.txt");
    const input = {
      checkId: "cyclomaticComplexity",
      engineIdentity: "test-engine-v1",
      policy: {
        severity: "error" as const,
        when: "relevant" as const,
        max: 20,
        blockWorsening: true,
      },
      checkTarget: {
        id: ".",
        kind: "repository" as const,
        relativeRoot: ".",
      },
      baselineRoot: baseline.root,
      targetRoot: target.root,
      mode: "index" as const,
      baseline: "HEAD" as const,
      target: "index" as const,
      relevantConfig: { max: 20, blockWorsening: true },
      nodeVersion: "24.0.0",
      platform: "linux",
      arch: "x64",
      zedbeeVersion: "0.1.0",
    };
    const original = await createObservationCacheKey(input);
    expect(original).toBe(
      "390c4160517545325dc3a85501ff6eef068227e36bac1b417b6ca4165a7cfde2",
    );
    const cacheKeyFor = createObservationCacheKeyBuilder(
      baseline.root,
      target.root,
      { mode: "index", baseline: "HEAD", target: "index" },
    );
    expect(await cacheKeyFor(input)).toBe(
      "390c4160517545325dc3a85501ff6eef068227e36bac1b417b6ca4165a7cfde2",
    );
    await target.write("value.txt", "changed\n");
    expect(await createObservationCacheKey(input)).not.toBe(original);
  });

  it("separates otherwise identical inspections by staged React declaration", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("src/value.ts", "export const value = 1;\n");
    const keys: string[] = [];
    const cache: ObservationCache = {
      get: async (key) => {
        keys.push(key);
        return undefined;
      },
      set: async () => undefined,
    };

    await dispatchChecks(
      [adapterFor("reactCorrectness")],
      contextFor(fixture.root, "^18.2.0"),
      {
        cache,
      },
    );
    await dispatchChecks(
      [adapterFor("reactCorrectness")],
      contextFor(fixture.root, "^19.0.0"),
      {
        cache,
      },
    );

    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });
});
