import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  managedRule,
  managedRuleIds,
  validateManagedRuleConfiguration,
} from "../../../../src/core/configuration/checks/eslint-rules.js";

describe("managed lint rule settings", () => {
  it("accepts bounded core and TypeScript ESLint rule overrides", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "no-console": "warn",
        "@typescript-eslint/no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_" },
        ],
      }),
    ).not.toThrow();
  });

  it("rejects rules owned by another managed check", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "jsx-a11y/no-autofocus": "off",
      }),
    ).toThrow(/reactAccessibility/u);
  });

  it("rejects unsupported private rules", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "company/private-rule": "error",
      }),
    ).toThrow(/unsupported rule/u);
  });

  it("accepts ESLint severity forms and full rule option arrays", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "no-console": 1,
        "no-alert": ["warn"],
        "no-restricted-syntax": [
          2,
          {
            selector: "CallExpression[callee.name='eval']",
            message: "Avoid eval in managed code.",
          },
        ],
      }),
    ).not.toThrow();
  });

  it("rejects malformed severity arrays before scanning", () => {
    const malformedRules = {
      "no-console": ["loud"],
    } as unknown as Parameters<typeof validateManagedRuleConfiguration>[1];

    expect(() =>
      validateManagedRuleConfiguration("lint", malformedRules),
    ).toThrow(/invalid rule configuration/u);
  });

  it("rejects invalid options using bundled rule schemas", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "no-restricted-syntax": [
          "error",
          {
            selector: 42,
            message: "selector must be a string",
          },
        ],
      }),
    ).toThrow(/invalid rule options/u);
  });

  it("rejects invalid rule options even when the requested severity is off", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "no-restricted-syntax": [
          "off",
          {
            selector: 42,
            message: "selector must be a string",
          },
        ],
      }),
    ).toThrow(/invalid rule options/u);
  });

  it("does not mutate caller-owned rule arrays or option objects during private validation", () => {
    const input = {
      "no-restricted-syntax": [
        "warn",
        {
          selector: "CallExpression[callee.name='eval']",
          message: "Avoid eval in managed code.",
        },
      ],
    } as const;
    const expected = {
      "no-restricted-syntax": [
        "warn",
        {
          selector: "CallExpression[callee.name='eval']",
          message: "Avoid eval in managed code.",
        },
      ],
    };

    const resolved = validateManagedRuleConfiguration("lint", input);

    expect(input).toEqual(expected);
    expect(resolved).toEqual(expected);
    const resolvedRule = resolved["no-restricted-syntax"];
    expect(Array.isArray(resolvedRule)).toBe(true);
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolvedRule)).toBe(true);
    expect(
      Array.isArray(resolvedRule) && Object.isFrozen(resolvedRule[1]),
    ).toBe(true);
  });

  it("accepts deeply frozen valid rule arrays", () => {
    const frozenRule = Object.freeze([
      "error",
      Object.freeze({
        selector: "CallExpression[callee.name='eval']",
        message: "Avoid eval in managed code.",
      }),
    ]) as unknown as Parameters<
      typeof validateManagedRuleConfiguration
    >[1][string];

    expect(() =>
      validateManagedRuleConfiguration("lint", {
        "no-restricted-syntax": frozenRule,
      }),
    ).not.toThrow();
  });

  it("rejects runtime-only rule option values before ESLint validation", () => {
    class RuntimeOption {
      readonly allow = ["warn"];
    }
    const cyclic: Record<string, unknown> = { allow: ["warn"] };
    cyclic.self = cyclic;
    const accessor = { marker: true } as Record<string, unknown>;
    Object.defineProperty(accessor, "allow", {
      enumerable: true,
      get: () => ["warn"],
    });
    const symbolKey = { allow: ["warn"] } as Record<string | symbol, unknown>;
    symbolKey[Symbol("hidden")] = "runtime-only";
    const hiddenKey = { allow: ["warn"] } as Record<string, unknown>;
    Object.defineProperty(hiddenKey, "hidden", {
      enumerable: false,
      value: "runtime-only",
    });

    const cases: readonly [string, unknown][] = [
      ["undefined", undefined],
      ["bigint", 1n],
      ["symbol", Symbol("option")],
      ["function", () => undefined],
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["class instance", new RuntimeOption()],
      ["Date", new Date("2026-08-21T00:00:00.000Z")],
      ["RegExp", /warn/u],
      ["Map", new Map([["allow", ["warn"]]])],
      ["Set", new Set(["warn"])],
      ["accessor", accessor],
      ["symbol key", symbolKey],
      ["non-enumerable key", hiddenKey],
      ["cycle", cyclic],
    ];

    for (const [label, option] of cases) {
      const rules = {
        "no-console": ["warn", option],
      } as unknown as Parameters<typeof validateManagedRuleConfiguration>[1];
      expect(
        () => validateManagedRuleConfiguration("lint", rules),
        label,
      ).toThrow(/JSON-compatible/u);
    }
  });

  it.each(["__proto__", "prototype", "constructor"])(
    "rejects the prototype-pollution option key %s",
    (unsafeKey) => {
      const option = { allow: ["warn"] } as Record<string, unknown>;
      Object.defineProperty(option, unsafeKey, {
        enumerable: true,
        value: "unsafe",
      });
      const rules = {
        "no-console": ["warn", option],
      } as unknown as Parameters<typeof validateManagedRuleConfiguration>[1];

      expect(() => validateManagedRuleConfiguration("lint", rules)).toThrow(
        /JSON-compatible/u,
      );
    },
  );

  it("rejects symbol keys on the rule map itself", () => {
    const rules = { "no-console": "warn" } as Record<string | symbol, unknown>;
    rules[Symbol("hidden-rule")] = "error";

    expect(() =>
      validateManagedRuleConfiguration(
        "lint",
        rules as Parameters<typeof validateManagedRuleConfiguration>[1],
      ),
    ).toThrow(/JSON-compatible/u);
  });

  it("blames the rule that is wrong, not one its options mention", () => {
    expect(() =>
      validateManagedRuleConfiguration("lint", {
        semi: "off",
        eqeqeq: ["error", "semi"],
      }),
    ).toThrow(expect.objectContaining({ ruleId: "eqeqeq" }));
  });

  it("keeps the options as written, without the defaults ESLint fills in", () => {
    const rules = { "accessor-pairs": ["error", {}] } as const;

    expect(validateManagedRuleConfiguration("lint", rules)).toEqual(rules);
  });

  it("finds only the rules that belong to the lint check", () => {
    const ids = managedRuleIds("lint");

    expect(ids).toContain("no-console");
    expect(ids).toContain("@typescript-eslint/no-unused-vars");
    expect(ids).not.toContain("jsx-a11y/no-autofocus");
    expect(managedRule("lint", "no-console")).toBeDefined();
    expect(managedRule("lint", "jsx-a11y/no-autofocus")).toBeUndefined();
    for (const unknown of [
      "constructor",
      "react/constructor",
      "no-console/no-console",
      "@typescript-eslint/",
      "/no-console",
    ])
      expect(managedRule("lint", unknown)).toBeUndefined();
  });

  it("says which options a rule accepts without repeating the ones written", () => {
    const problemWith = (
      rules: Parameters<typeof validateManagedRuleConfiguration>[1],
    ) => {
      try {
        validateManagedRuleConfiguration("lint", rules);
      } catch (error) {
        return String(error);
      }
      return "accepted";
    };
    const choice = problemWith({ eqeqeq: ["error", "private should be text"] });
    expect(choice).toContain("should be equal to one of the allowed values.");
    expect(choice).not.toContain("private");
    expect(
      problemWith({
        "no-restricted-syntax": ["error", { selector: 42, message: "x" }],
      }),
    ).toMatch(/should be string|should match/u);
  });

  it("loads no plugin to check one of ESLint's own rules", async () => {
    const script = `
      const { createRequire } = await import("node:module");
      const { validateManagedRuleConfiguration } = await import(process.argv[1]);
      validateManagedRuleConfiguration("lint", { eqeqeq: "off" });
      const loaded = Object.keys(createRequire(process.argv[1]).cache);
      console.log(loaded.filter((path) =>
        /node_modules[\\\\/](typescript|typescript-eslint|eslint-plugin-)/.test(path)).length,
        loaded.filter((path) => /eslint[\\\\/]lib[\\\\/]rules[\\\\/]eqeqeq/.test(path)).length);
    `;
    const { stdout } = await execa(process.execPath, [
      "--input-type=module",
      "--eval",
      script,
      pathToFileURL(resolve("dist/core/configuration/checks/eslint-rules.js"))
        .href,
    ]);
    expect(stdout).toBe("0 1");
  });
});
