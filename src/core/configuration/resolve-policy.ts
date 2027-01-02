import { defined } from "../../shared/defined.js";
import { validateAccessibilitySettings } from "./checks/accessibility.js";
import { validateManagedRuleConfiguration } from "./checks/eslint-rules.js";
import type { CheckId } from "../catalog/check-ids.js";
import type { ResolvedCheckPolicyPatch } from "./resolved-config.js";
import type { ConfigFile } from "./schema.js";
import type { CheckPolicyInput } from "./schema/checks.js";
import { isConfigurableRuleCheckId } from "./settings-registry.js";

/** One check's settings as written, ready to merge onto another policy. */
export function policyPatch(
  checkId: CheckId,
  input: CheckPolicyInput,
): ResolvedCheckPolicyPatch {
  if (typeof input === "string") return { severity: input };
  const { settings, rules, entryPoints, ...fields } =
    input as ResolvedCheckPolicyPatch;
  return Object.freeze(
    defined({
      ...fields,
      // Only `zedbee init` reads who wrote a policy.
      generated: undefined,
      entryPoints: entryPoints && Object.freeze([...entryPoints]),
      settings:
        settings &&
        (checkId === "reactAccessibility"
          ? validateAccessibilitySettings(settings)
          : Object.freeze({ ...settings })),
      rules:
        rules && isConfigurableRuleCheckId(checkId)
          ? validateManagedRuleConfiguration(checkId, rules)
          : undefined,
    }),
  );
}

export function policyInput(
  checks: NonNullable<ConfigFile["checks"]>,
  checkId: CheckId,
): CheckPolicyInput | undefined {
  return checks[checkId] as CheckPolicyInput | undefined;
}
