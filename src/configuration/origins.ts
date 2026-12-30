import type { ProfileId } from "./profile-ids.js";
import type {
  ResolvedCheckPolicies,
  ResolvedCheckPolicyPatch,
  ResolvedCheckPolicy,
} from "./resolved-config.js";
import { CHECK_IDS } from "../catalog/check-ids.js";
import type { CheckId } from "../catalog/check-ids.js";
import type {
  ResolvedConfigurationOrigins,
  SettingOrigin,
} from "./settings-definition.js";
import { managedPolicyScalarKeys } from "./settings-registry.js";

export type MutableCheckPathOrigins = {
  -readonly [K in keyof ResolvedCheckPolicies]: Record<string, SettingOrigin>;
};

export function emptyOrigins(): MutableCheckPathOrigins {
  return Object.fromEntries(
    CHECK_IDS.map((checkId) => [checkId, {}]),
  ) as MutableCheckPathOrigins;
}

export function freezeOrigins(
  origins: MutableCheckPathOrigins,
): ResolvedConfigurationOrigins {
  return Object.freeze(
    Object.fromEntries(
      CHECK_IDS.map((checkId) => [
        checkId,
        Object.freeze({ ...origins[checkId] }),
      ]),
    ),
  ) as ResolvedConfigurationOrigins;
}

export function recordOrigin(
  origins: MutableCheckPathOrigins,
  checkId: CheckId,
  key: string,
  origin: SettingOrigin,
): void {
  origins[checkId][key] = origin;
}

export function originForRepository(
  configPath: string | undefined,
): SettingOrigin {
  return Object.freeze(
    configPath === undefined
      ? { kind: "repository" as const }
      : { kind: "repository" as const, configPath },
  );
}

export function policyOriginKeys(
  checkId: CheckId,
  policy: ResolvedCheckPolicy | ResolvedCheckPolicyPatch,
): readonly string[] {
  const keys = ["severity", "when", ...managedPolicyScalarKeys(checkId)].filter(
    (key) => Object.hasOwn(policy, key),
  );
  if ("settings" in policy && policy.settings !== undefined) {
    keys.push(...Object.keys(policy.settings).map((key) => `settings.${key}`));
  }
  if ("rules" in policy && policy.rules !== undefined) {
    keys.push(...Object.keys(policy.rules).map((key) => `rules.${key}`));
  }
  return keys;
}

export function recordPatchOrigins(
  origins: Record<CheckId, Record<string, SettingOrigin>>,
  checkId: CheckId,
  patch: ResolvedCheckPolicyPatch | undefined,
  origin: SettingOrigin,
): void {
  if (patch === undefined) return;
  for (const key of policyOriginKeys(checkId, patch))
    recordOrigin(origins, checkId, key, origin);
}

export function profileOrigins(
  checks: ResolvedCheckPolicies,
  profile: ProfileId,
): MutableCheckPathOrigins {
  const origins = emptyOrigins();
  const profileOrigin: SettingOrigin = Object.freeze({
    kind: "profile",
    profile,
  });
  for (const checkId of CHECK_IDS) {
    for (const key of policyOriginKeys(checkId, checks[checkId])) {
      recordOrigin(origins, checkId, key, profileOrigin);
    }
  }
  return origins;
}
