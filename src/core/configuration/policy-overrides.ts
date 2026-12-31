import type { CheckId } from "../catalog/check-ids.js";
import { pathMatcher } from "../../shared/path-matcher.js";
import { freezeRuleSettings } from "./freeze-rule-settings.js";
import type {
  ResolvedCheckPolicies,
  ResolvedCheckPolicy,
  ResolvedCheckPolicyPatch,
  ResolvedPolicyOverride,
} from "./resolved-config.js";

const overrideMatchers = new WeakMap<
  ResolvedPolicyOverride,
  (path: string) => boolean
>();

export function overrideMatchesAny(
  override: ResolvedPolicyOverride,
  candidates: readonly string[],
): boolean {
  let matches = overrideMatchers.get(override);
  if (matches === undefined) {
    matches = pathMatcher(override.files, override.excludeFiles);
    overrideMatchers.set(override, matches);
  }
  return candidates.some(matches);
}

export function mergePolicyPatch<K extends CheckId>(
  policy: Readonly<ResolvedCheckPolicies[K]>,
  patch: ResolvedCheckPolicyPatch,
): Readonly<ResolvedCheckPolicies[K]>;

export function mergePolicyPatch(
  policy: Readonly<ResolvedCheckPolicy>,
  patch: ResolvedCheckPolicyPatch,
): Readonly<ResolvedCheckPolicy> {
  const merged: Record<string, unknown> = { ...policy, ...patch };
  if ("settings" in policy && patch.settings !== undefined) {
    merged.settings = Object.freeze({
      ...(policy.settings as Readonly<Record<string, unknown>>),
      ...(patch.settings as Readonly<Record<string, unknown>>),
    });
  }
  if ("rules" in policy && patch.rules !== undefined) {
    merged.rules = freezeRuleSettings({ ...policy.rules, ...patch.rules });
  }
  return Object.freeze(merged) as unknown as Readonly<ResolvedCheckPolicy>;
}
