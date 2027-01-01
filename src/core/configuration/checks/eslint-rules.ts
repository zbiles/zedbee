import { isRecord } from "../../../shared/is-record.js";
import { copyStrictJson, isUnsafeJsonKey } from "../strict-json.js";
import type { ConfigurableRuleCheckId } from "../settings-registry.js";
import { managedHooksPlugin } from "../react-hooks/managed-hooks-plugin.js";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Rule } from "eslint";
import type { EslintRuleConfiguration } from "../settings-definition.js";
import { freezeRuleSettings } from "../freeze-rule-settings.js";

const require = createRequire(import.meta.url);
const eslintRoot = dirname(require.resolve("eslint/package.json"));

export type RuleCheckId = ConfigurableRuleCheckId;

export class ManagedRuleConfigurationError extends TypeError {
  readonly ruleId?: string;

  constructor(message: string, ruleId?: string) {
    super(message);
    this.name = "ManagedRuleConfigurationError";
    if (ruleId !== undefined) this.ruleId = ruleId;
  }
}

type RuleModules = Readonly<Record<string, Rule.RuleModule>>;

/** One package's rules, loaded only when something asks about one of them. */
interface RuleSource {
  readonly checkId: RuleCheckId;
  readonly rule: (name: string) => Rule.RuleModule | undefined;
  readonly names: () => Iterable<string>;
}

function pluginSource(checkId: RuleCheckId, load: () => unknown): RuleSource {
  const rules = () => (load() as { readonly rules: RuleModules }).rules;
  return {
    checkId,
    rule: (name) => (Object.hasOwn(rules(), name) ? rules()[name] : undefined),
    names: () => Object.keys(rules()),
  };
}

/** ESLint loads each of its own rules on first use. */
function coreRules(): ReadonlyMap<string, Rule.RuleModule> {
  return (
    require("eslint/use-at-your-own-risk") as {
      readonly builtinRules: ReadonlyMap<string, Rule.RuleModule>;
    }
  ).builtinRules;
}

/** ESLint's own rules have no prefix in their names. */
const CORE_PREFIX = undefined;

const RULE_SOURCES: ReadonlyMap<string | undefined, RuleSource> = new Map<
  string | undefined,
  RuleSource
>([
  [
    CORE_PREFIX,
    {
      checkId: "lint",
      rule: (name) => coreRules().get(name),
      names: () => coreRules().keys(),
    },
  ],
  [
    "@typescript-eslint",
    pluginSource(
      "lint",
      () =>
        (require("typescript-eslint") as typeof import("typescript-eslint"))
          .plugin,
    ),
  ],
  [
    "react",
    pluginSource("reactCorrectness", () => require("eslint-plugin-react")),
  ],
  ["react-hooks", pluginSource("reactCorrectness", managedHooksPlugin)],
  [
    "jsx-a11y",
    pluginSource("reactAccessibility", () => require("eslint-plugin-jsx-a11y")),
  ],
]);

function splitRuleId(ruleId: string): {
  readonly prefix: string | undefined;
  readonly name: string;
} {
  const slash = ruleId.lastIndexOf("/");
  return slash === -1
    ? { prefix: CORE_PREFIX, name: ruleId }
    : { prefix: ruleId.slice(0, slash), name: ruleId.slice(slash + 1) };
}

/** The check a rule belongs to, and its code. Undefined for an unknown rule. */
function findRule(ruleId: string) {
  const { prefix, name } = splitRuleId(ruleId);
  const source = RULE_SOURCES.get(prefix);
  const rule = source?.rule(name);
  return source === undefined || rule === undefined
    ? undefined
    : { checkId: source.checkId, rule };
}

/** One of a check's rules, without loading the packages of the others. */
export function managedRule(
  checkId: RuleCheckId,
  ruleId: string,
): Rule.RuleModule | undefined {
  const found = findRule(ruleId);
  return found?.checkId === checkId ? found.rule : undefined;
}

/** Every rule of a check. This loads all of them. */
export function managedRuleIds(checkId: RuleCheckId): readonly string[] {
  return [...RULE_SOURCES].flatMap(([prefix, source]) =>
    source.checkId === checkId
      ? Array.from(source.names(), (name) =>
          prefix === CORE_PREFIX ? name : `${prefix}/${name}`,
        )
      : [],
  );
}

function jsonCompatibilityError(
  ruleId?: string,
): ManagedRuleConfigurationError {
  return new ManagedRuleConfigurationError(
    "Managed rule options must contain only JSON-compatible data.",
    ruleId,
  );
}

function cloneJsonCompatibleRules(
  input: Readonly<Record<string, EslintRuleConfiguration>>,
): Record<string, EslintRuleConfiguration> {
  if (!isRecord(input)) {
    throw jsonCompatibilityError();
  }
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    throw jsonCompatibilityError();
  }
  const clone: Record<string, EslintRuleConfiguration> = {};
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || isUnsafeJsonKey(key)) {
      throw jsonCompatibilityError(typeof key === "string" ? key : undefined);
    }
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      throw jsonCompatibilityError(key);
    }
    clone[key] = copyStrictJson(
      descriptor.value,
      new Set([input]),
      () => jsonCompatibilityError(key),
      false,
    ) as EslintRuleConfiguration;
  }
  return clone;
}

function clonePlainValidationValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainValidationValue(item));
  }

  if (typeof value === "object" && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        clonePlainValidationValue(item),
      ]),
    );
  }

  return value;
}

function validationRuleConfiguration(
  configuration: EslintRuleConfiguration,
): EslintRuleConfiguration {
  const clone = clonePlainValidationValue(configuration);
  if (!Array.isArray(clone)) return 2;
  return [2, ...clone.slice(1)] as EslintRuleConfiguration;
}

function isValidSeverity(value: unknown): boolean {
  return (
    value === "off" ||
    value === "warn" ||
    value === "error" ||
    value === 0 ||
    value === 1 ||
    value === 2
  );
}

function assertValidSeverity(
  checkId: RuleCheckId,
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): void {
  for (const [ruleId, configuration] of Object.entries(rules)) {
    const severity = Array.isArray(configuration)
      ? configuration[0]
      : configuration;
    if (!isValidSeverity(severity)) {
      throw new ManagedRuleConfigurationError(
        `invalid rule configuration for managed ${checkId} rules.`,
        ruleId,
      );
    }
  }
}

function validationRuleSettings(
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): Record<string, EslintRuleConfiguration> {
  return Object.fromEntries(
    Object.entries(rules).map(([ruleId, configuration]) => [
      ruleId,
      validationRuleConfiguration(configuration),
    ]),
  );
}

/** ESLint wants each rule inside the plugin its name starts with. */
function pluginsWithRules(ruleIds: readonly string[]) {
  const plugins: Record<string, { rules: Record<string, Rule.RuleModule> }> =
    {};
  for (const ruleId of ruleIds) {
    const { prefix, name } = splitRuleId(ruleId);
    const plugin = (plugins[prefix ?? "@"] ??= {
      rules: {},
    });
    plugin.rules[name] = findRule(ruleId)!.rule;
  }
  return plugins;
}

function validateWithPinnedEslintConfig(
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): void {
  const { Config } = require(join(eslintRoot, "lib/config/config.js")) as {
    readonly Config: new (config: unknown) => unknown;
  };
  const js: unknown = require(join(eslintRoot, "lib/languages/js/index.js"));
  const plugins = pluginsWithRules(Object.keys(rules));
  new Config({
    language: "@/js",
    plugins: { ...plugins, "@": { ...plugins["@"], languages: { js } } },
    rules: validationRuleSettings(rules),
  });
}

/**
 * What ESLint expects instead. Its message starts with the value that was
 * written, which is never repeated.
 */
function expectedOptions(message: string): string {
  const expected = /^\s*Value .* (should .*?)\.?$/mu.exec(message)?.[1];
  return expected === undefined ? "" : `: ${expected}`;
}

function validateRuleId(checkId: RuleCheckId, ruleId: string): void {
  if (/[\p{Cc}\p{Cf}]/u.test(ruleId)) {
    throw new ManagedRuleConfigurationError(
      "A managed rule name contains a control character.",
      ruleId,
    );
  }
  const owner = findRule(ruleId)?.checkId;
  if (owner === checkId) return;
  throw new ManagedRuleConfigurationError(
    owner === undefined
      ? `Managed rule "${ruleId}" is an unsupported rule.`
      : `Managed rule "${ruleId}" belongs to ${owner}, not ${checkId}.`,
    ruleId,
  );
}

function validateRuleOptions(
  checkId: RuleCheckId,
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): void {
  try {
    assertValidSeverity(checkId, rules);
    validateWithPinnedEslintConfig(rules);
  } catch (error) {
    if (error instanceof ManagedRuleConfigurationError) throw error;
    const message = error instanceof Error ? error.message : "";
    throw new ManagedRuleConfigurationError(
      `invalid rule options for managed ${checkId} rules${expectedOptions(message)}.`,
      Object.keys(rules).find((ruleId) => message.includes(`"${ruleId}"`)),
    );
  }
}

export function validateManagedRuleConfiguration(
  checkId: RuleCheckId,
  input: Readonly<Record<string, EslintRuleConfiguration>>,
): Readonly<Record<string, EslintRuleConfiguration>> {
  const detached = cloneJsonCompatibleRules(input);
  for (const ruleId of Object.keys(detached)) {
    validateRuleId(checkId, ruleId);
  }
  validateRuleOptions(checkId, detached);
  return freezeRuleSettings(detached);
}
