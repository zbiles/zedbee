import type {
  EslintRuleConfiguration,
  EslintRuleSeverity,
} from "./settings-definition.js";

function freezeDeep<T>(value: T): T {
  if (Array.isArray(value))
    return Object.freeze(value.map((item) => freezeDeep(item))) as T;
  if (typeof value === "object" && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      return Object.freeze(value);
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, freezeDeep(item)]),
      ),
    ) as T;
  }
  return value;
}

type RuleSettings = Readonly<Record<string, EslintRuleConfiguration>>;

/** A rule's later setting. A severity alone keeps the options, as in ESLint. */
function mergeRule(
  earlier: EslintRuleConfiguration | undefined,
  later: EslintRuleConfiguration,
): EslintRuleConfiguration {
  if (!Array.isArray(earlier)) return later;
  const [severity, ...options] = Array.isArray(later) ? later : [later];
  return options.length > 0
    ? later
    : [severity as EslintRuleSeverity, ...(earlier.slice(1) as unknown[])];
}

export function mergeRuleSettings(
  earlier: RuleSettings,
  later: RuleSettings = {},
): RuleSettings {
  return freezeRuleSettings({
    ...earlier,
    ...Object.fromEntries(
      Object.entries(later).map(([ruleId, setting]) => [
        ruleId,
        mergeRule(earlier[ruleId], setting),
      ]),
    ),
  });
}

/** Pure detachment only; rule inventory/options validation remains in rule-settings. */
export function freezeRuleSettings(rules: RuleSettings): RuleSettings {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(rules).map(([ruleId, configuration]) => [
        ruleId,
        freezeDeep(configuration),
      ]),
    ),
  ) as RuleSettings;
}
