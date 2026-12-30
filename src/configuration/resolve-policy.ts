import { validateAccessibilitySettings } from "./checks/accessibility.js";
import {
  type DuplicationSettings,
  duplicationSettingsSchema,
} from "./checks/duplication.js";
import {
  type RuleCheckId,
  validateManagedRuleConfiguration,
} from "./checks/eslint-rules.js";
import {
  type FormattingEngine,
  type FormattingSettings,
  formattingSettingsSchema,
} from "./checks/formatting.js";
import { freezeRuleSettings } from "./freeze-rule-settings.js";
import type {
  ResolvedCheckPolicyPatch,
  CheckSeverity,
  CheckTiming,
  ResolvedCheckPolicy,
  ResolvedCheckPolicies,
} from "./resolved-config.js";
import type { ConfigFile } from "./schema.js";
import type { CheckId } from "../catalog/check-ids.js";
import type { CheckPolicyInput } from "./schema/checks.js";
import type { EslintRuleConfiguration } from "./settings-definition.js";
import { isConfigurableRuleCheckId } from "./settings-registry.js";

function isRuleCheckId(checkId: CheckId): checkId is RuleCheckId {
  return isConfigurableRuleCheckId(checkId);
}

function settingsPatch(
  checkId: CheckId,
  settings: NonNullable<ResolvedCheckPolicyPatch["settings"]>,
): ResolvedCheckPolicyPatch["settings"] {
  return checkId === "reactAccessibility"
    ? validateAccessibilitySettings(settings)
    : Object.freeze({ ...settings });
}

function rulesPatch(
  checkId: CheckId,
  rules: NonNullable<ResolvedCheckPolicyPatch["rules"]>,
): ResolvedCheckPolicyPatch["rules"] {
  if (!isRuleCheckId(checkId)) {
    throw new TypeError(`${checkId} does not support managed rule overrides`);
  }
  return validateManagedRuleConfiguration(checkId, rules);
}

export function policyPatch(
  checkId: CheckId,
  input: CheckPolicyInput,
): ResolvedCheckPolicyPatch {
  if (typeof input === "string") {
    return { severity: input };
  }

  const objectInput = input as ResolvedCheckPolicyPatch;
  const patch: {
    severity?: CheckSeverity;
    entryPoints?: readonly string[];
    when?: CheckTiming;
    max?: number;
    threshold?: number;
    engine?: FormattingEngine;
    settings?: ResolvedCheckPolicyPatch["settings"];
    rules?: ResolvedCheckPolicyPatch["rules"];
    blockWorsening?: boolean;
    onUnavailable?: "block" | "warn";
    typeInformation?: "required" | "when-available";
  } = {};
  if (objectInput.entryPoints !== undefined)
    patch.entryPoints = Object.freeze([...objectInput.entryPoints]);
  if (objectInput.severity !== undefined) patch.severity = objectInput.severity;
  if (objectInput.when !== undefined) patch.when = objectInput.when;
  if (objectInput.max !== undefined) patch.max = objectInput.max;
  if (objectInput.threshold !== undefined)
    patch.threshold = objectInput.threshold;
  if (objectInput.engine !== undefined) patch.engine = objectInput.engine;
  if (objectInput.settings !== undefined) {
    patch.settings = settingsPatch(checkId, objectInput.settings);
  }
  if (objectInput.rules !== undefined) {
    patch.rules = rulesPatch(checkId, objectInput.rules);
  }
  if (objectInput.blockWorsening !== undefined) {
    patch.blockWorsening = objectInput.blockWorsening;
  }
  if (objectInput.onUnavailable !== undefined) {
    patch.onUnavailable = objectInput.onUnavailable;
  }
  if (objectInput.typeInformation !== undefined) {
    patch.typeInformation = objectInput.typeInformation;
  }
  return Object.freeze(patch) as ResolvedCheckPolicyPatch;
}

function freezeRules(
  rules: Readonly<Record<string, EslintRuleConfiguration>>,
): Readonly<Record<string, EslintRuleConfiguration>> {
  return freezeRuleSettings(rules);
}

function freezeFormattingSettings(
  settings: Readonly<FormattingSettings>,
): Readonly<FormattingSettings> {
  return Object.freeze(formattingSettingsSchema.parse(settings));
}

function freezeDuplicationSettings(
  settings: Readonly<DuplicationSettings>,
): Readonly<DuplicationSettings> {
  return Object.freeze(duplicationSettingsSchema.parse(settings));
}

export function resolvePolicy(
  checkId: CheckId,
  base: ResolvedCheckPolicy,
  patchInput: ResolvedCheckPolicyPatch | undefined,
): ResolvedCheckPolicy {
  const patch = patchInput ?? {};
  switch (checkId) {
    case "formatting": {
      const basePolicy = base as ResolvedCheckPolicies["formatting"];
      const settingsPatch = patch.settings as
        Partial<FormattingSettings> | undefined;
      const engine = patch.engine ?? basePolicy.engine;
      if (engine === "project" && settingsPatch !== undefined) {
        throw new TypeError(
          'Managed formatting settings cannot be combined with engine "project".',
        );
      }
      return Object.freeze({
        ...basePolicy,
        ...patch,
        engine,
        settings: freezeFormattingSettings({
          ...basePolicy.settings,
          ...settingsPatch,
        }),
      });
    }
    case "duplication": {
      const basePolicy = base as ResolvedCheckPolicies["duplication"];
      const settingsPatch = patch.settings as
        Partial<DuplicationSettings> | undefined;
      return Object.freeze({
        ...basePolicy,
        ...patch,
        settings: freezeDuplicationSettings({
          ...basePolicy.settings,
          ...settingsPatch,
        }),
      });
    }
    case "reactAccessibility": {
      const basePolicy = base as ResolvedCheckPolicies["reactAccessibility"];
      return Object.freeze({
        ...basePolicy,
        ...patch,
        settings: validateAccessibilitySettings({
          ...basePolicy.settings,
          ...patch.settings,
        }),
        rules: freezeRules({ ...basePolicy.rules, ...patch.rules }),
      });
    }
    case "lint":
    case "reactCorrectness": {
      const basePolicy = base as ResolvedCheckPolicies[typeof checkId];
      return Object.freeze({
        ...basePolicy,
        ...patch,
        rules: freezeRules({ ...basePolicy.rules, ...patch.rules }),
      });
    }
    default:
      return Object.freeze({ ...base, ...patch });
  }
}

export function policyInput(
  checks: NonNullable<ConfigFile["checks"]>,
  checkId: CheckId,
): CheckPolicyInput | undefined {
  return checks[checkId] as CheckPolicyInput | undefined;
}
