import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEffectiveBehaviorFingerprint } from "../../../../../src/features/check-engine/domain/cache-key/behavior-fingerprint.js";
import type { ObservationCache } from "../../../../../src/core/checks/cache/store.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { CheckId } from "../../../../../src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../../src/core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../../../src/core/git/change-set.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import {
  contextFor,
  adapterFor,
  unchanged,
  changed,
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

function behavior(
  config: ResolvedConfig,
  checkId: CheckId,
  paths: readonly string[] = [],
  changeSet: ChangeSet = unchanged,
) {
  return createEffectiveBehaviorFingerprint(config, changeSet)(checkId, paths);
}

describe("observation cache keys", () => {
  it("uses each analyzer's exact extension case semantics in file behavior mapping", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("src/value.ts", "export const value = 1;\n");
    const paths = ["src/value.ts", "src/ignored.TS"];
    const keyPair = async (
      checkId: CheckId,
      base: ResolvedConfig,
      withUppercaseOverride: ResolvedConfig,
    ): Promise<readonly string[]> => {
      const keys: string[] = [];
      const cache: ObservationCache = {
        get: async (key) => {
          keys.push(key);
          return undefined;
        },
        set: async () => undefined,
      };
      await dispatchChecks(
        [adapterFor(checkId)],
        contextFor(fixture.root, "^19.0.0", base, paths),
        { cache },
      );
      await dispatchChecks(
        [adapterFor(checkId)],
        contextFor(fixture.root, "^19.0.0", withUppercaseOverride, paths),
        { cache },
      );
      return keys;
    };

    const reactBase = resolveConfig({
      schemaVersion: 2,
      checks: {
        reactCorrectness: {
          severity: "error",
          rules: { "react/jsx-key": "warn" },
        },
      },
    });
    const reactOverride = resolveConfig({
      schemaVersion: 2,
      checks: {
        reactCorrectness: {
          severity: "error",
          rules: { "react/jsx-key": "warn" },
        },
      },
      overrides: [
        {
          files: ["src/ignored.TS"],
          checks: {
            reactCorrectness: { rules: { "react/jsx-key": "error" } },
          },
        },
      ],
    });
    const complexityBase = resolveConfig({
      schemaVersion: 2,
      checks: { cyclomaticComplexity: { severity: "error", max: 10 } },
    });
    const complexityOverride = resolveConfig({
      schemaVersion: 2,
      checks: { cyclomaticComplexity: { severity: "error", max: 10 } },
      overrides: [
        {
          files: ["src/ignored.TS"],
          checks: { cyclomaticComplexity: { max: 20 } },
        },
      ],
    });

    const reactKeys = await keyPair(
      "reactCorrectness",
      reactBase,
      reactOverride,
    );
    const complexityKeys = await keyPair(
      "cyclomaticComplexity",
      complexityBase,
      complexityOverride,
    );

    expect(reactKeys).toHaveLength(2);
    expect(reactKeys[0]).not.toBe(reactKeys[1]);
    expect(complexityKeys).toHaveLength(2);
    expect(complexityKeys[0]).not.toBe(complexityKeys[1]);
  });

  it.each([
    {
      name: "formatting singleQuote",
      checkId: "formatting" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: { formatting: { settings: { singleQuote: false } } },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: { formatting: { settings: { singleQuote: true } } },
      }),
    },
    {
      name: "lint no-console rule",
      checkId: "lint" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: { lint: { rules: { "no-console": "warn" } } },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: { lint: { rules: { "no-console": "error" } } },
      }),
    },
    {
      name: "React rule options",
      checkId: "reactCorrectness" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: {
          reactCorrectness: {
            rules: {
              "react/jsx-key": ["error", { checkFragmentShorthand: false }],
            },
          },
        },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: {
          reactCorrectness: {
            rules: {
              "react/jsx-key": ["error", { checkFragmentShorthand: true }],
            },
          },
        },
      }),
    },
    {
      name: "complexity maximum",
      checkId: "cyclomaticComplexity" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: { cyclomaticComplexity: { max: 10 } },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: { cyclomaticComplexity: { max: 11 } },
      }),
    },
    {
      name: "complexity worsening policy",
      checkId: "readabilityComplexity" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: { readabilityComplexity: { blockWorsening: true } },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: { readabilityComplexity: { blockWorsening: false } },
      }),
    },
    {
      name: "duplication minTokens",
      checkId: "duplication" as const,
      left: resolveConfig({
        schemaVersion: 2,
        checks: { duplication: { settings: { minTokens: 50 } } },
      }),
      right: resolveConfig({
        schemaVersion: 2,
        checks: { duplication: { settings: { minTokens: 75 } } },
      }),
    },
  ])("separates $name behavior", ({ checkId, left, right }) => {
    expect(behavior(left, checkId)).not.toEqual(behavior(right, checkId));
  });

  it("separates a matching override but ignores an unrelated override", () => {
    const root = resolveConfig({
      schemaVersion: 2,
      checks: { lint: { rules: { "no-console": "warn" } } },
    });
    const overridden = resolveConfig({
      schemaVersion: 2,
      checks: { lint: { rules: { "no-console": "warn" } } },
      overrides: [
        {
          files: ["src/**"],
          checks: { lint: { rules: { "no-console": "error" } } },
        },
      ],
    });

    expect(behavior(root, "lint", ["src/value.ts"])).not.toEqual(
      behavior(overridden, "lint", ["src/value.ts"]),
    );
    expect(behavior(root, "lint", ["test/value.ts"])).toEqual(
      behavior(overridden, "lint", ["test/value.ts"]),
    );
  });

  it("normalizes target rename policy paths before fingerprinting", () => {
    const config = resolveConfig({
      schemaVersion: 2,
      checks: { lint: { rules: { "no-console": "warn" } } },
      overrides: [
        {
          files: ["test/**"],
          checks: { lint: { rules: { "no-console": "off" } } },
        },
      ],
    });
    const changeSet = changed({
      path: "test/new.test.ts",
      previousPath: "src/old.ts",
      status: "renamed",
      addedRanges: [],
    });

    expect(behavior(config, "lint", ["src/old.ts"], changeSet).files).toEqual([
      {
        path: "test/new.test.ts",
        policy: expect.objectContaining({
          rules: expect.objectContaining({ "no-console": "off" }),
        }),
      },
    ]);
  });

  it("retains option-array order while ignoring object and rule insertion order", () => {
    const left = resolveConfig({
      schemaVersion: 2,
      checks: {
        lint: {
          rules: {
            "no-console": ["warn", { allow: ["warn", "error"] }],
            eqeqeq: "error",
          },
        },
      },
    });
    const equivalent = resolveConfig({
      schemaVersion: 2,
      checks: {
        lint: {
          rules: {
            eqeqeq: "error",
            "no-console": ["warn", { allow: ["warn", "error"] }],
          },
        },
      },
    });
    const reorderedOptions = resolveConfig({
      schemaVersion: 2,
      checks: {
        lint: {
          rules: {
            eqeqeq: "error",
            "no-console": ["warn", { allow: ["error", "warn"] }],
          },
        },
      },
    });

    expect(behavior(left, "lint", ["z.ts", "a.ts"])).toEqual(
      behavior(equivalent, "lint", ["a.ts", "z.ts"]),
    );
    expect(behavior(left, "lint", ["z.ts", "a.ts"])).not.toEqual(
      behavior(reorderedOptions, "lint", ["a.ts", "z.ts"]),
    );
  });

  it("includes the selected behavior profile", () => {
    const fast = resolveConfig({ schemaVersion: 2, profile: "fast" });
    const recommended = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
    });

    expect(behavior(fast, "lint")).not.toEqual(behavior(recommended, "lint"));
  });

  it("excludes configuration paths and presentation-only origins", () => {
    const config = resolveConfig(
      {
        schemaVersion: 2,
        checks: { lint: { rules: { "no-console": "warn" } } },
      },
      "/repo/.zedbeerc.jsonc",
    );
    const relabeled = {
      ...config,
      configPath: "/private/presentation-only.jsonc",
      configurationOrigins: Object.freeze({
        ...config.configurationOrigins,
        lint: Object.freeze({
          ...config.configurationOrigins.lint,
          rules: Object.freeze({
            kind: "repository" as const,
            configPath: "/private/presentation-only.jsonc",
          }),
        }),
      }),
    };

    expect(behavior(config, "lint", ["src/value.ts"])).toEqual(
      behavior(relabeled, "lint", ["src/value.ts"]),
    );
  });
});
