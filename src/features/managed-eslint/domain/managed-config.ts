import { SOURCE_GLOBS } from "../../../core/project/source-paths.js";
import { defined } from "../../../shared/defined.js";
import {
  validateAccessibilitySettings,
  type AccessibilitySettings,
} from "../../../core/configuration/checks/accessibility.js";
import js from "@eslint/js";
import type { ESLint, Linter } from "eslint";
import type * as ts from "typescript";
import tseslint from "typescript-eslint";
import { managedTypescriptPlugin } from "./comment-directive.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../../core/configuration/file-policy.js";
import type { EslintRuleConfiguration } from "../../../core/configuration/settings-definition.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { markUnresettableAnalyzerState } from "../../../core/checks/processes/retention.js";
import { cyclomaticHotspotRule } from "./cyclomatic-hotspot-rule.js";
import { KNOWN_GLOBALS } from "./known-globals.js";
import { readabilityComplexityRule } from "./readability-rule.js";
import {
  managedReactAccessibilityConfig,
  managedReactCorrectnessConfig,
  type ReactRenderer,
} from "./react-config.js";
import {
  validateManagedRuleConfiguration,
  type RuleCheckId,
} from "../../../core/configuration/checks/eslint-rules.js";

const JAVASCRIPT_FILES = ["**/*.{js,jsx,mjs,cjs}"];
const TYPESCRIPT_FILES = ["**/*.{ts,tsx,mts,cts}"];

export const readabilityComplexityPlugin: ESLint.Plugin = Object.freeze({
  rules: Object.freeze({
    "readability-complexity": readabilityComplexityRule,
    "cyclomatic-hotspot": cyclomaticHotspotRule,
  }),
});

export type ManagedEslintMode =
  "lint" | "complexity" | "react-correctness" | "react-accessibility";

export type ReactCorrectnessConfigFactory = (
  reactVersion: string,
  renderer?: ReactRenderer,
) => Linter.Config;

export interface ManagedConfigOptions {
  readonly mode: ManagedEslintMode;
  readonly managedIgnores: readonly string[];
  readonly accessibilitySettings?: Readonly<AccessibilitySettings>;
  readonly ruleOverrides?: Readonly<Record<string, EslintRuleConfiguration>>;
  readonly reactVersion?: string;
  readonly reactRenderer?: ReactRenderer;
  readonly reactCorrectnessConfigFactory?: ReactCorrectnessConfigFactory;
  readonly typedProject?: {
    readonly programs: readonly ts.Program[];
  };
  readonly typeInformation?: "basic";
  readonly projectServiceRoot?: string;
  readonly trackAnalyzerState?: boolean;
}

interface FileRuleGroup {
  readonly fingerprint: string;
  readonly accessibilitySettings?: Readonly<AccessibilitySettings>;
  readonly files: readonly string[];
  readonly rules: Readonly<Record<string, EslintRuleConfiguration>>;
}

const frozenRuleValueFingerprints = new WeakMap<object, string>();

// Deep-frozen rule maps built by groupFilesByRules, keyed to the check that
// validated them. managedConfig reuses them instead of validating again.
const validatedRuleGroups = new WeakMap<object, RuleCheckId>();

function stableRuleValue(value: unknown): string {
  const frozen =
    typeof value === "object" && value !== null && Object.isFrozen(value);
  if (frozen) {
    const cached = frozenRuleValueFingerprints.get(value);
    if (cached !== undefined) return cached;
  }
  if (Array.isArray(value)) {
    const encoded = `[${value.map((item) => stableRuleValue(item)).join(",")}]`;
    if (frozen) frozenRuleValueFingerprints.set(value, encoded);
    return encoded;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([left], [right]) =>
      compareCodeUnits(left, right),
    );
    const encodedObject = `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableRuleValue(item)}`)
      .join(",")}}`;
    if (frozen) frozenRuleValueFingerprints.set(value, encodedObject);
    return encodedObject;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new TypeError("Managed rule configuration is not serializable.");
  }
  return encoded;
}

export function groupFilesByRules(
  files: readonly string[],
  side: SnapshotSide,
  resolve: FilePolicyResolver,
  checkId: RuleCheckId,
): readonly FileRuleGroup[] {
  const groups = new Map<
    string,
    {
      files: string[];
      rules: FileRuleGroup["rules"];
      accessibilitySettings?: Readonly<AccessibilitySettings>;
    }
  >();
  const validatedByInput = new Map<object, FileRuleGroup["rules"]>();
  for (const file of [...files].sort(compareCodeUnits)) {
    const policy = resolve(checkId as CheckId, file, side);
    if (policy.severity === "off" || !("rules" in policy)) continue;
    let rules = validatedByInput.get(policy.rules);
    if (rules === undefined) {
      const validated = validateManagedRuleConfiguration(checkId, policy.rules);
      rules = Object.freeze(
        Object.fromEntries(
          Object.entries(validated).sort(([left], [right]) =>
            compareCodeUnits(left, right),
          ),
        ),
      );
      validatedRuleGroups.set(rules, checkId);
      // Resolved rule maps are frozen. A caller-supplied mutable policy must
      // still be validated on every visit.
      if (Object.isFrozen(policy.rules))
        validatedByInput.set(policy.rules, rules);
    }
    const accessibilitySettings =
      checkId === "reactAccessibility" && "settings" in policy
        ? validateAccessibilitySettings(policy.settings)
        : undefined;
    const fingerprint = stableRuleValue(
      accessibilitySettings === undefined
        ? rules
        : { rules, settings: accessibilitySettings },
    );
    const group = groups.get(fingerprint);
    if (group === undefined) {
      groups.set(fingerprint, {
        files: [file],
        rules,
        ...defined({ accessibilitySettings }),
      });
    } else {
      group.files.push(file);
    }
  }
  return Object.freeze(
    [...groups.entries()]
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([fingerprint, group]) =>
        Object.freeze({
          fingerprint,
          files: Object.freeze(group.files),
          rules: group.rules,
          ...defined({ accessibilitySettings: group.accessibilitySettings }),
        }),
      ),
  );
}

export function ruleCheckId(mode: ManagedEslintMode): RuleCheckId | undefined {
  switch (mode) {
    case "lint":
      return "lint";
    case "react-correctness":
      return "reactCorrectness";
    case "react-accessibility":
      return "reactAccessibility";
    case "complexity":
      return undefined;
  }
}

function modePlugins(options: ManagedConfigOptions): Linter.Config | undefined {
  switch (options.mode) {
    case "lint":
      return {
        files: SOURCE_GLOBS,
        plugins: { "@typescript-eslint": managedTypescriptPlugin },
      };
    case "react-correctness":
      if (options.reactVersion === undefined) {
        throw new TypeError(
          "Managed React correctness requires a React version.",
        );
      }
      return (
        options.reactCorrectnessConfigFactory ?? managedReactCorrectnessConfig
      )(options.reactVersion, options.reactRenderer);
    case "react-accessibility":
      return managedReactAccessibilityConfig(options.accessibilitySettings);
    case "complexity":
      return {
        files: SOURCE_GLOBS,
        plugins: {
          zedbee: readabilityComplexityPlugin,
        },
        rules: {
          complexity: ["error", { max: 0 }],
          "zedbee/readability-complexity": "error",
          "zedbee/cyclomatic-hotspot": "error",
        },
      };
  }
}

function lintPresetLanguageOptions(
  presetConfig: Linter.Config,
  typedProject: ManagedConfigOptions["typedProject"],
  projectServiceRoot: string | undefined,
): NonNullable<Linter.Config["languageOptions"]> {
  const languageOptions = {
    ...presetConfig.languageOptions,
    parser: tseslint.parser,
  };
  if (typedProject === undefined && projectServiceRoot === undefined)
    return languageOptions;
  const parserOptions = presetConfig.languageOptions?.parserOptions;
  return {
    ...languageOptions,
    parserOptions: {
      ...(typeof parserOptions === "object" && parserOptions !== null
        ? parserOptions
        : {}),
      ...(typedProject === undefined
        ? { projectService: true, tsconfigRootDir: projectServiceRoot }
        : { programs: [...typedProject.programs] }),
    },
  };
}

function lintPresetConfigs(options: ManagedConfigOptions): Linter.Config[] {
  const presets =
    options.typedProject !== undefined ||
    options.projectServiceRoot !== undefined
      ? tseslint.configs.recommendedTypeChecked
      : options.typeInformation === "basic"
        ? tseslint.configs.recommended
        : [];
  return presets.map((entry) => {
    const presetConfig = entry as Linter.Config;
    return {
      ...presetConfig,
      files: TYPESCRIPT_FILES,
      languageOptions: lintPresetLanguageOptions(
        presetConfig,
        options.typedProject,
        options.projectServiceRoot,
      ),
      ...(presetConfig.rules === undefined
        ? {}
        : { rules: { ...presetConfig.rules } }),
      ...(presetConfig.plugins === undefined
        ? {}
        : {
            plugins: {
              ...presetConfig.plugins,
              "@typescript-eslint": managedTypescriptPlugin,
            },
          }),
    };
  });
}

/** Basic lint has no type information, so type-aware rules are dropped. */
function basicLintRules(
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): Readonly<Record<string, EslintRuleConfiguration>> {
  const plugin = tseslint.plugin as unknown as {
    rules?: Record<string, unknown>;
  };
  return Object.freeze(
    Object.fromEntries(
      Object.entries(rules).filter(([ruleId]) => {
        if (!ruleId.startsWith("@typescript-eslint/")) return true;
        const name = ruleId.slice("@typescript-eslint/".length);
        const rule = plugin.rules?.[name] as
          { meta?: { docs?: { requiresTypeChecking?: boolean } } } | undefined;
        return rule?.meta?.docs?.requiresTypeChecking !== true;
      }),
    ),
  );
}

function ruleOverrideConfig(
  options: ManagedConfigOptions,
): Linter.Config | undefined {
  if (options.ruleOverrides === undefined) return undefined;
  const checkId = ruleCheckId(options.mode);
  if (checkId === undefined) {
    throw new TypeError("Managed complexity does not accept rule overrides.");
  }
  let rules =
    validatedRuleGroups.get(options.ruleOverrides) === checkId
      ? options.ruleOverrides
      : validateManagedRuleConfiguration(checkId, options.ruleOverrides);
  if (options.mode === "lint" && options.typeInformation === "basic")
    rules = basicLintRules(rules);
  if (Object.keys(rules).length === 0) return undefined;
  return {
    files: SOURCE_GLOBS,
    rules: rules as Linter.RulesRecord,
  };
}

const RESETTABLE_REACT_HOOKS_RULES = [
  "react-hooks/rules-of-hooks",
  "react-hooks/exhaustive-deps",
];

function enablesUnresettableHooksRule(
  config: readonly Linter.Config[],
): boolean {
  const effective = Object.assign(
    {},
    ...config.map((entry) => entry.rules ?? {}),
  ) as Linter.RulesRecord;
  return Object.entries(effective).some(([name, setting]) => {
    if (
      !name.startsWith("react-hooks/") ||
      RESETTABLE_REACT_HOOKS_RULES.includes(name)
    )
      return false;
    const severity = Array.isArray(setting) ? setting[0] : setting;
    return severity !== "off" && severity !== 0;
  });
}

export function managedConfig(
  options: ManagedConfigOptions,
): readonly Linter.Config[] {
  const config: Linter.Config[] = [
    { ignores: [...options.managedIgnores] },
    {
      files: JAVASCRIPT_FILES,
      languageOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
    },
    {
      files: TYPESCRIPT_FILES,
      languageOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        parser: tseslint.parser,
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
    },
  ];
  if (options.mode === "lint") {
    config.push({
      files: JAVASCRIPT_FILES,
      languageOptions: { globals: { ...KNOWN_GLOBALS } },
      rules: {
        ...js.configs.recommended.rules,
        // A `global process` comment is harmless when the name is known.
        "no-redeclare": ["error", { builtinGlobals: false }],
      },
    });
    config.push(...lintPresetConfigs(options));
  }
  const plugins = modePlugins(options);
  if (plugins !== undefined) config.push(plugins);
  const overrides = ruleOverrideConfig(options);
  if (overrides !== undefined) config.push(overrides);
  if (
    options.trackAnalyzerState !== false &&
    options.mode === "react-correctness" &&
    enablesUnresettableHooksRule(config)
  )
    markUnresettableAnalyzerState();
  return config;
}
