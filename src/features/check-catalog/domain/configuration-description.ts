import type { CheckId } from "../../../core/catalog/check-ids.js";
import { immutableConfigurationSnapshot } from "../../../core/configuration/immutable-configuration.js";
import type {
  ResolvedCheckPolicy,
  ResolvedCheckPolicyPatch,
  ResolvedConfig,
} from "../../../core/configuration/resolved-config.js";
import type { SettingOrigin } from "../../../core/configuration/settings-definition.js";
import {
  managedPolicyScalarKeys,
  managedSettingDefinition,
  isConfigurableRuleCheckId,
} from "../../../core/configuration/settings-registry.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { EffectiveSettingDescription } from "../../../core/checks/contract/description.js";
import type { CheckConfigurationDescription } from "../../../core/checks/contract/description.js";

function orderedRecord<T>(
  entries: readonly (readonly [string, T])[],
  preserveOrder = false,
) {
  const orderedEntries = preserveOrder
    ? entries
    : [...entries].sort(([left], [right]) => compareCodeUnits(left, right));
  return Object.freeze(Object.fromEntries(orderedEntries)) as Readonly<
    Record<string, T>
  >;
}

function repositoryValueSource(
  origin: SettingOrigin | undefined,
): EffectiveSettingDescription["source"] {
  return origin?.kind === "repository" ? "repository" : "profile";
}

function configurationValueSnapshot(value: unknown): unknown {
  return immutableConfigurationSnapshot(value);
}

function ruleValueEntries(
  rules: Readonly<Record<string, unknown>>,
): [string, unknown][] {
  return Object.keys(rules)
    .sort(compareCodeUnits)
    .map((key) => [`rules.${key}`, rules[key]]);
}

function policyValueEntries(
  checkId: CheckId,
  policy: ResolvedCheckPolicy,
): readonly (readonly [string, unknown])[] {
  const entries: [string, unknown][] = [];
  for (const key of managedPolicyScalarKeys(checkId)) {
    if (key in policy) {
      entries.push([key, policy[key as keyof ResolvedCheckPolicy]]);
    }
  }
  if ("settings" in policy) {
    const settings = policy.settings as Readonly<Record<string, unknown>>;
    const definition = managedSettingDefinition(checkId);
    const settingKeys =
      definition === undefined ? [] : Object.keys(definition.describe);
    for (const key of settingKeys) {
      if (settings[key] !== undefined)
        entries.push([`settings.${key}`, settings[key]]);
    }
  }
  if ("rules" in policy && isConfigurableRuleCheckId(checkId)) {
    entries.push(...ruleValueEntries(policy.rules));
  }
  return entries;
}

function patchValueEntries(
  checkId: CheckId,
  patch: ResolvedCheckPolicyPatch,
): readonly (readonly [string, unknown])[] {
  const entries: [string, unknown][] = [];
  for (const key of ["severity", "when", ...managedPolicyScalarKeys(checkId)]) {
    if (key in patch) {
      entries.push([key, patch[key as keyof ResolvedCheckPolicyPatch]]);
    }
  }
  if (patch.settings !== undefined) {
    for (const key of Object.keys(patch.settings).sort(compareCodeUnits)) {
      entries.push([
        `settings.${key}`,
        (patch.settings as Readonly<Record<string, unknown>>)[key],
      ]);
    }
  }
  if (patch.rules !== undefined && isConfigurableRuleCheckId(checkId)) {
    entries.push(...ruleValueEntries(patch.rules));
  }
  return entries;
}

export function describeConfiguration(
  checkId: CheckId,
  config: ResolvedConfig,
): CheckConfigurationDescription {
  const values = orderedRecord(
    policyValueEntries(checkId, config.checks[checkId]).map(([key, value]) => {
      const source = repositoryValueSource(
        config.configurationOrigins[checkId][key],
      );
      return [
        key,
        Object.freeze({
          value: configurationValueSnapshot(value),
          source,
          customized: source === "repository",
        }),
      ] as const;
    }),
    checkId === "formatting",
  );
  const overrides = Object.freeze(
    config.overrides
      .map((override) => {
        const patch = override.checks[checkId];
        if (patch === undefined) return undefined;
        return Object.freeze({
          files: Object.freeze([...override.files]),
          ...(override.excludeFiles === undefined
            ? {}
            : { excludeFiles: Object.freeze([...override.excludeFiles]) }),
          values: orderedRecord(
            patchValueEntries(checkId, patch).map(([key, value]) => [
              key,
              configurationValueSnapshot(value),
            ]),
          ),
        });
      })
      .filter(
        (
          override,
        ): override is Readonly<{
          readonly files: readonly string[];
          readonly excludeFiles?: readonly string[];
          readonly values: Readonly<Record<string, unknown>>;
        }> => override !== undefined,
      ),
  );
  return Object.freeze({
    customized:
      Object.values(values).some(({ customized }) => customized) ||
      overrides.length > 0,
    values,
    overrides,
  });
}
