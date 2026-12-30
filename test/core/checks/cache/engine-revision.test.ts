import { deadCodeAdapter } from "../../../../src/features/dead-code/domain/adapter.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ObservationCacheStore,
  type ObservationCache,
} from "../../../../src/core/checks/cache/store.js";
import type {
  CheckAdapter,
  CheckObservationSet,
  CheckRunContext,
} from "../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import {
  createObservationCacheEngineIdentityResolver,
  observationCacheEngineIdentity,
} from "../../../../src/core/checks/contract/engine-identity.js";
import { duplicationAdapter } from "../../../../src/features/duplication/domain/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { contextFor, adapter } from "./key-fixture.js";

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
  it("changes the dead-code cache identity after its WASI helper changes", () => {
    let helperVersion = "0.10.3";
    const identity = createObservationCacheEngineIdentityResolver((name) =>
      name === "@tybys/wasm-util" ? helperVersion : "1.0.0",
    );
    const before = identity("deadCode");
    helperVersion = "0.10.4";
    expect(identity("deadCode")).not.toBe(before);
  });

  it.each([
    {
      checkId: "duplication",
      legacyIdentity:
        "jscpd@104.5.6+typescript@103.4.5+zedbee-clone-normalization-v2",
    },
    {
      checkId: "cyclomaticComplexity",
      legacyIdentity:
        "eslint@101.2.3+typescript-eslint@102.3.4+typescript@103.4.5+complexity-v3",
    },
    {
      checkId: "readabilityComplexity",
      legacyIdentity:
        "eslint@101.2.3+typescript-eslint@102.3.4+typescript@103.4.5+zedbee-readability-v3",
    },
  ] as const)(
    "misses a completed $checkId entry from the obsolete engine revision",
    async ({ checkId, legacyIdentity }) => {
      const fixture = await createInspectionFixture();
      await fixture.write("src/value.ts", "export const value = 1;\n");
      const values = new Map<string, CheckObservationSet>();
      const cache: ObservationCache = {
        get: async (key) => values.get(key),
        set: async (key, value) => {
          values.set(key, value);
        },
      };
      const context = contextFor(
        fixture.root,
        "^19.0.0",
        resolveConfig({
          schemaVersion: 2,
          checks: { [checkId]: { severity: "error", when: "always" } },
        }),
      );
      let collections = 0;
      const countingAdapter: CheckAdapter = {
        ...adapter,
        id: checkId,
        collect: async (run) => {
          collections += 1;
          return {
            checkId,
            target: run.target,
            baselineObservations: [],
            targetObservations: [],
          };
        },
      };

      await dispatchChecks([countingAdapter], context, {
        cache,
        cacheEngineIdentity: () => legacyIdentity,
      });
      const versions = new Map([
        ["jscpd", "104.5.6"],
        ["eslint", "101.2.3"],
        ["typescript-eslint", "102.3.4"],
        ["typescript", "103.4.5"],
      ]);
      const currentIdentity = createObservationCacheEngineIdentityResolver(
        (name) => versions.get(name),
      )(checkId);
      if (currentIdentity === undefined) {
        throw new Error("Expected a current complexity engine identity");
      }
      await dispatchChecks([countingAdapter], context, {
        cache,
        cacheEngineIdentity: () => currentIdentity,
      });

      expect(collections).toBe(2);
    },
  );

  it("does not reuse cached duplication paths from basename normalization", async () => {
    const [fixture, cacheFixture] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    const source = [
      "export function example(value: number) {",
      "  const result = {};",
      ...Array.from(
        { length: 14 },
        (_, index) => `  result.item${index} = value + ${index};`,
      ),
      "  return result;",
      "}",
      "",
    ].join("\n");
    const sourceFiles = [
      "components/a/index.ts",
      "components/b/index.ts",
      "index.ts",
    ];
    await fixture.writeJson("package.json", { name: "fixture", private: true });
    await fixture.write(sourceFiles[0]!, source);
    await fixture.write(sourceFiles[1]!, source);
    await fixture.write("index.ts", "export const unrelated = true;\n");
    const inspection = await inspectRepository(fixture.root);
    const config = resolveConfig({
      schemaVersion: 2,
      checks: { duplication: { severity: "error", threshold: 0 } },
    });
    const context = {
      ...contextFor(inspection.snapshotRoot, "^19.0.0", config, sourceFiles),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    const cache = new ObservationCacheStore({ root: cacheFixture.root });
    const legacyOptions = {
      cache,
      cacheEngineIdentity: () => "jscpd@5.0.15+zedbee-clone-normalization-v1",
    };
    // The previous adapter accepted nested index.ts clones as root index.ts
    // when the unrelated root file was also in the inspected source inventory.
    const legacyAdapter = {
      ...duplicationAdapter,
      collect: async (context: CheckRunContext) => ({
        checkId: "duplication",
        target: context.target,
        baselineObservations: [],
        targetObservations: [1, 2].map((fragment) => ({
          check: "duplication",
          rule: "duplicate-fragment",
          identity: `clone:legacy/fragment=${fragment}`,
          severity: "error" as const,
          message: "Duplicated code exceeds the configured project threshold.",
          location: { file: "index.ts", startLine: 1, endLine: 18 },
        })),
      }),
    };
    await dispatchChecks([legacyAdapter], context, legacyOptions);
    const [legacyHit] = await dispatchChecks(
      [
        {
          ...legacyAdapter,
          collect: async () => {
            throw new Error("Expected cached legacy observations");
          },
        },
      ],
      context,
      legacyOptions,
    );
    expect(legacyHit?.result.status).toBe("completed");
    expect(
      legacyHit?.result.findings.map(({ location }) => location?.file),
    ).toEqual(["index.ts", "index.ts"]);

    const [current] = await dispatchChecks([duplicationAdapter], context, {
      cache,
    });

    expect(current?.result.status).toBe("completed");
    expect(
      current?.result.findings.map(({ location }) => location?.file).sort(),
    ).toEqual(["components/a/index.ts", "components/b/index.ts"]);
  });

  it("versions React correctness calibration in the engine identity", () => {
    expect(observationCacheEngineIdentity("reactCorrectness")).toContain(
      "zedbee-react-calibration-v3-source-moves",
    );
  });

  it("identifies captured lint, types, and Knip engines", () => {
    expect(observationCacheEngineIdentity("lint")).toContain(
      "typescript-eslint@",
    );
    expect(observationCacheEngineIdentity("types")).toContain("typescript@");
    expect(observationCacheEngineIdentity("deadCode")).toContain(
      "knip-snapshot-wasi-11.24.2",
    );
  });
});

it("does not reuse a completed dead-code observation from before snapshot-specific explicit entries", async () => {
  const fixture = await createInspectionFixture();
  await fixture.write("src/value.ts", "export const value=1;");
  const values = new Map<string, CheckObservationSet>();
  const cache: ObservationCache = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value);
    },
  };
  const current = createObservationCacheEngineIdentityResolver(() => "1.0.0")(
    "deadCode",
  );
  if (current === undefined) throw new Error("Missing dead-code identity");
  const legacy = current.replace(
    "v11-vite-policy-snapshots",
    "v10-vite-html-entries",
  );
  await fixture.writeJson("package.json", {
    name: "next-app",
    dependencies: { next: "16" },
  });
  const inspection = await inspectRepository(fixture.root);
  const base = contextFor(
    fixture.root,
    "1",
    resolveConfig({
      schemaVersion: 2,
      checks: { deadCode: { severity: "error", when: "always" } },
    }),
  );
  const run = {
    ...base,
    repositoryRoot: inspection.snapshotRoot,
    snapshots: {
      ...base.snapshots,
      baselineDir: inspection.snapshotRoot,
      targetDir: inspection.snapshotRoot,
    },
    baselineInspection: inspection,
    targetInspection: inspection,
  };
  let collections = 0;
  const counting: CheckAdapter = {
    ...deadCodeAdapter,
    id: "deadCode",
    collect: async (context) => {
      collections++;
      return deadCodeAdapter.collect(context);
    },
  };
  await dispatchChecks([counting], run, {
    cache,
    cacheEngineIdentity: () => legacy,
  });
  await dispatchChecks([counting], run, {
    cache,
    cacheEngineIdentity: () => current,
  });
  await dispatchChecks([counting], run, {
    cache,
    cacheEngineIdentity: () => current,
  });
  expect(collections).toBe(2);
});
