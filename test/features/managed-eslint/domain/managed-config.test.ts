import { managedHooksPlugin } from "../../../../src/core/configuration/react-hooks/managed-hooks-plugin.js";
import { managedAccessibilityPlugin } from "../../../../src/features/managed-eslint/domain/managed-accessibility-plugin.js";
import { createRequire } from "node:module";
import js from "@eslint/js";
import type { ESLint } from "eslint";
import reactPlugin from "eslint-plugin-react";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import { managedTypescriptPlugin } from "../../../../src/features/managed-eslint/domain/comment-directive.js";
import {
  reuseJavascriptParser,
  reuseTypescriptParser,
} from "../../../../src/features/managed-eslint/domain/parse-store.js";
import { describe, expect, test } from "vitest";
import {
  groupFilesByRules,
  managedConfig,
  readabilityComplexityPlugin,
  type ManagedEslintMode,
} from "../../../../src/features/managed-eslint/domain/managed-config.js";
import type { FilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import { managedReactCorrectnessConfig } from "../../../../src/features/managed-eslint/domain/react-config.js";
import { withAnalyzerRetentionState } from "../../../../src/core/checks/processes/retention.js";

const require = createRequire(import.meta.url);
const jsxA11yPlugin = require("eslint-plugin-jsx-a11y") as ESLint.Plugin;

const modes: readonly ManagedEslintMode[] = [
  "lint",
  "complexity",
  "react-correctness",
  "react-accessibility",
];

describe("managedConfig", () => {
  test("marks compiler-backed hooks state for retirement while ordinary hooks remain reusable", async () => {
    const defaults = { retire: false };
    await withAnalyzerRetentionState(defaults, async () => {
      managedConfig({
        mode: "react-correctness",
        reactVersion: "19.2.0",
        managedIgnores: [],
      });
    });
    expect(defaults.retire).toBe(true);
    const ordinary = { retire: false };
    const disabledCompiler = Object.fromEntries(
      Object.keys(reactHooksPlugin.rules)
        .filter((name) => !["rules-of-hooks", "exhaustive-deps"].includes(name))
        .map((name) => [`react-hooks/${name}`, "off" as const]),
    );
    await withAnalyzerRetentionState(ordinary, async () => {
      managedConfig({
        mode: "react-correctness",
        reactVersion: "19.2.0",
        managedIgnores: [],
        ruleOverrides: disabledCompiler,
      });
    });
    expect(ordinary.retire).toBe(false);
  });
  test("calibrates React correctness settings to the supplied version", () => {
    expect(managedReactCorrectnessConfig("18.3.1").settings).toEqual({
      react: { version: "18.3.1" },
    });
    expect(managedReactCorrectnessConfig("19.2.0").settings).toEqual({
      react: { version: "19.2.0" },
    });
  });

  test("uses only Zedbee-owned parser and plugin objects", () => {
    const allowedPlugins = new Set<unknown>([
      tseslint.plugin,
      managedTypescriptPlugin,
      reactPlugin,
      managedHooksPlugin(),
      jsxA11yPlugin,
      managedAccessibilityPlugin(),
      readabilityComplexityPlugin,
    ]);
    const allowedParsers = new Set<unknown>([
      reuseJavascriptParser,
      reuseTypescriptParser,
    ]);

    for (const mode of modes) {
      const config = managedConfig({
        mode,
        managedIgnores: [],
        ...(mode === "react-correctness" ? { reactVersion: "19.2.0" } : {}),
      });
      for (const entry of config) {
        for (const plugin of Object.values(entry.plugins ?? {})) {
          expect(typeof plugin).not.toBe("string");
          expect(allowedPlugins.has(plugin)).toBe(true);
        }
        const parser = entry.languageOptions?.parser;
        if (parser !== undefined) {
          expect(typeof parser).not.toBe("string");
          expect(allowedParsers.has(parser)).toBe(true);
        }
      }
    }

    expect(js.configs.recommended.rules).toBeDefined();
  });

  test("requires a React version only for correctness mode", () => {
    expect(() =>
      managedConfig({ mode: "react-correctness", managedIgnores: [] }),
    ).toThrow(/React version/u);

    for (const mode of ["lint", "complexity", "react-accessibility"] as const) {
      expect(() => managedConfig({ mode, managedIgnores: [] })).not.toThrow();
    }
  });

  test("keeps managed ignores in their own flat-config entry", () => {
    const config = managedConfig({
      mode: "lint",
      managedIgnores: ["coverage/**", "vendor/**"],
    });

    expect(config[0]).toEqual({ ignores: ["coverage/**", "vendor/**"] });
    expect(config.slice(1).every((entry) => entry.ignores === undefined)).toBe(
      true,
    );
  });

  test("appends detached validated rule overrides after managed presets", () => {
    const allow = ["warn"];
    const options = { allow };
    const rule = ["warn", options] as const;
    const input = { "no-console": rule };
    const config = managedConfig({
      mode: "lint",
      managedIgnores: [],
      ruleOverrides: input,
    });
    const override = config.at(-1);

    expect(override).toEqual({
      files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
      rules: { "no-console": ["warn", { allow: ["warn"] }] },
    });
    expect(override?.rules).not.toBe(input);
    expect(override?.rules?.["no-console"]).not.toBe(rule);
    expect((override?.rules?.["no-console"] as readonly unknown[])[1]).not.toBe(
      options,
    );
    expect(Object.isFrozen(override?.rules)).toBe(true);
    expect(Object.isFrozen(override?.rules?.["no-console"])).toBe(true);
    expect(
      Object.isFrozen(
        (override?.rules?.["no-console"] as readonly unknown[])[1],
      ),
    ).toBe(true);

    allow[0] = "error";
    expect(override?.rules).toEqual({
      "no-console": ["warn", { allow: ["warn"] }],
    });
  });

  test("revalidates rule ownership at the managed engine config boundary", () => {
    expect(() =>
      managedConfig({
        mode: "lint",
        managedIgnores: [],
        ruleOverrides: { "react/jsx-key": "off" },
      }),
    ).toThrow(/belongs to reactCorrectness/u);
    expect(() =>
      managedConfig({
        mode: "react-accessibility",
        managedIgnores: [],
        ruleOverrides: { "company/private-rule": "error" },
      }),
    ).toThrow(/unsupported rule/u);
  });

  test("validates hidden-only rule maps at the managed engine boundary", () => {
    const symbolOnly = {} as Record<string | symbol, unknown>;
    symbolOnly[Symbol("hidden-rule")] = "warn";
    const nonEnumerableOnly: Record<string, unknown> = {};
    Object.defineProperty(nonEnumerableOnly, "no-console", {
      enumerable: false,
      value: "warn",
    });

    for (const ruleOverrides of [symbolOnly, nonEnumerableOnly]) {
      expect(() =>
        managedConfig({
          mode: "lint",
          managedIgnores: [],
          ruleOverrides: ruleOverrides as NonNullable<
            Parameters<typeof managedConfig>[0]["ruleOverrides"]
          >,
        }),
      ).toThrow(/JSON-compatible/u);
    }
  });

  test("preserves the default config shape for an ordinary empty rule map", () => {
    expect(
      managedConfig({
        mode: "lint",
        managedIgnores: [],
        ruleOverrides: {},
      }),
    ).toEqual(managedConfig({ mode: "lint", managedIgnores: [] }));
  });

  test("removes configured rules that need types from basic TypeScript lint", () => {
    const config = managedConfig({
      mode: "lint",
      managedIgnores: [],
      typeInformation: "basic",
      ruleOverrides: {
        "@typescript-eslint/no-floating-promises": "error",
        "@typescript-eslint/no-unused-vars": "warn",
      },
    });

    expect(config.at(-1)?.rules).toEqual({
      "@typescript-eslint/no-unused-vars": "warn",
    });
    expect(
      config.some(
        (entry) =>
          entry.rules?.["@typescript-eslint/no-floating-promises"] !==
          undefined,
      ),
    ).toBe(false);
  });

  test("groups identical effective rules deterministically and skips off files", () => {
    const resolve = ((_checkId: string, file: string, _side: string) => ({
      severity: file === "generated/off.js" ? "off" : "error",
      when: "relevant",
      rules:
        file === "src/z.js"
          ? { "no-debugger": "error", "no-console": "warn" }
          : { "no-console": "warn", "no-debugger": "error" },
    })) as FilePolicyResolver;

    expect(
      groupFilesByRules(
        ["src/z.js", "generated/off.js", "src/a.js"],
        "target",
        resolve,
        "lint",
      ),
    ).toEqual([
      {
        fingerprint: '{"no-console":"warn","no-debugger":"error"}',
        files: ["src/a.js", "src/z.js"],
        rules: { "no-console": "warn", "no-debugger": "error" },
      },
    ]);
  });

  test("rejects non-JSON rule options before calculating group fingerprints", () => {
    const resolve = ((_checkId: string, file: string, _side: string) => ({
      severity: "error",
      when: "relevant",
      rules: {
        "no-console": [
          "warn",
          file === "src/date.js" ? new Date(0) : /collision/u,
        ],
      },
    })) as FilePolicyResolver;

    expect(() =>
      groupFilesByRules(
        ["src/date.js", "src/regexp.js"],
        "target",
        resolve,
        "lint",
      ),
    ).toThrow(/JSON-compatible/u);
  });
});
