import { accessibilitySettingsSchema } from "./checks/accessibility.js";
import { duplicationSettingsSchema } from "./checks/duplication.js";
import { formattingSettingsSchema } from "./checks/formatting.js";
import type { CheckId } from "../catalog/check-ids.js";

export const CONFIGURABLE_CHECK_IDS = [
  "formatting",
  "lint",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "duplication",
  "reactCorrectness",
  "reactAccessibility",
] as const satisfies readonly CheckId[];

type ConfigurableCheckId = (typeof CONFIGURABLE_CHECK_IDS)[number];

export const CONFIGURABLE_RULE_CHECK_IDS = [
  "lint",
  "reactCorrectness",
  "reactAccessibility",
] as const satisfies readonly ConfigurableCheckId[];

export type ConfigurableRuleCheckId =
  (typeof CONFIGURABLE_RULE_CHECK_IDS)[number];

const SETTINGS_SCHEMAS: Readonly<
  Partial<
    Record<CheckId, { readonly shape: Readonly<Record<string, unknown>> }>
  >
> = Object.freeze({
  formatting: formattingSettingsSchema,
  duplication: duplicationSettingsSchema,
  reactAccessibility: accessibilitySettingsSchema,
});

/** The names a check's "settings" may use. Empty when it has none. */
export function managedSettingKeys(checkId: CheckId): readonly string[] {
  return Object.keys(SETTINGS_SCHEMAS[checkId]?.shape ?? {});
}

export function isConfigurableRuleCheckId(
  checkId: string,
): checkId is ConfigurableRuleCheckId {
  return CONFIGURABLE_RULE_CHECK_IDS.includes(
    checkId as ConfigurableRuleCheckId,
  );
}

/** Common fields have their own checks-command columns. Nested fields are expanded separately. */
export function managedPolicyScalarKeys(checkId: CheckId): readonly string[] {
  return POLICY_KEYS[checkId].filter(
    (key) => !["severity", "when", "settings", "rules"].includes(key),
  );
}

const POLICY_KEYS = Object.freeze({
  formatting: ["engine", "severity", "settings", "when"],
  lint: ["engine", "rules", "severity", "typeInformation", "when"],
  types: ["severity", "when"],
  cyclomaticComplexity: ["blockWorsening", "max", "severity", "when"],
  readabilityComplexity: ["blockWorsening", "max", "severity", "when"],
  structuralSecurity: ["severity", "when"],
  secrets: ["severity", "when"],
  duplication: ["settings", "severity", "threshold", "when"],
  dependencyArchitecture: ["severity", "when"],
  deadCode: ["entryPoints", "severity", "when"],
  reactCorrectness: ["rules", "severity", "when"],
  reactAccessibility: ["rules", "settings", "severity", "when"],
  vulnerabilities: ["onUnavailable", "severity", "when"],
} as const satisfies Readonly<Record<CheckId, readonly string[]>>);

/** Names that apply to the whole repository, so an override cannot use them. */
const REPOSITORY_ONLY_KEYS: Readonly<
  Partial<Record<CheckId, readonly string[]>>
> = Object.freeze({
  duplication: ["settings", "threshold"],
  deadCode: ["entryPoints"],
  vulnerabilities: ["onUnavailable"],
});

export function isRepositoryOnlyKey(checkId: CheckId, key: string): boolean {
  return REPOSITORY_ONLY_KEYS[checkId]?.includes(key) === true;
}

/** Every name a check accepts in the settings file. */
export function managedPolicyKeys(checkId: CheckId): readonly string[] {
  return POLICY_KEYS[checkId];
}
