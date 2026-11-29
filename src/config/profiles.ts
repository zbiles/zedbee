import { assertProjectEslintConfiguration } from "./target-policy.js";
import {
  DEFAULT_ACCESSIBILITY_SETTINGS,
  validateAccessibilitySettings,
} from "../checks/react/accessibility-settings.js";
import {
  CHECK_IDS,
  type CheckId,
  type CheckPolicyInput,
  type CheckSeverity,
  type CheckTiming,
  type ConfigFile,
  type PathExclusion,
  type ProfileId,
  type ResolvedCheckPolicies,
  type ResolvedCheckPolicy,
  type ResolvedCheckPolicyPatch,
  type ResolvedConfig,
  type ResolvedPolicyOverride,
} from "./schema.js";
import { normalizeAgentGuidance } from "../reporting/agent-guidance.js";
import {
  DEFAULT_FORMATTING_SETTINGS,
  formattingSettingsSchema,
  type FormattingEngine,
  type FormattingSettings,
} from "../checks/prettier/settings.js";
import {
  DEFAULT_DUPLICATION_SETTINGS,
  duplicationSettingsSchema,
  type DuplicationSettings,
} from "../checks/duplication/settings.js";
import {
  freezeRuleSettings,
  validateManagedRuleConfiguration,
  type RuleCheckId,
} from "../checks/eslint/rule-settings.js";
import type {
  EslintRuleConfiguration,
  ResolvedConfigurationOrigins,
  SettingOrigin,
} from "./settings-definition.js";
import {
  isConfigurableRuleCheckId,
  managedPolicyScalarKeys,
} from "./settings-registry.js";

const FAST_CHECKS = new Set<CheckId>([
  "formatting",
  "lint",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "reactCorrectness",
  "reactAccessibility",
]);
const RECOMMENDED_CHECKS = new Set<CheckId>([
  ...FAST_CHECKS,
  "types",
  "secrets",
]);
const THOROUGH_CHECKS = new Set<CheckId>(CHECK_IDS);

const PROFILE_ENABLED_CHECKS: Readonly<
  Record<ProfileId, ReadonlySet<CheckId>>
> = {
  fast: FAST_CHECKS,
  recommended: RECOMMENDED_CHECKS,
  thorough: THOROUGH_CHECKS,
};

type MutableCheckPolicies = {
  -readonly [K in keyof ResolvedCheckPolicies]: ResolvedCheckPolicies[K];
};

/** Working copy in which every check key holds the broad union. */
type MutableAllCheckPolicies = Record<CheckId, ResolvedCheckPolicy>;

type MutableCheckPathOrigins = {
  -readonly [K in keyof ResolvedCheckPolicies]: Record<string, SettingOrigin>;
};

function baseChecks(profile: ProfileId): MutableCheckPolicies {
  const enabled = PROFILE_ENABLED_CHECKS[profile];
  const common = (checkId: CheckId) => ({
    severity: enabled.has(checkId) ? ("error" as const) : ("off" as const),
    when: "relevant" as const,
  });
  return {
    formatting: {
      ...common("formatting"),
      engine: "managed",
      settings: DEFAULT_FORMATTING_SETTINGS,
    },
    lint: {
      ...common("lint"),
      engine: "managed",
      rules: Object.freeze({}),
      typeInformation: "required",
    },
    types: common("types"),
    cyclomaticComplexity: {
      ...common("cyclomaticComplexity"),
      max: 20,
      blockWorsening: true,
    },
    readabilityComplexity: {
      ...common("readabilityComplexity"),
      max: 15,
      blockWorsening: true,
    },
    structuralSecurity: common("structuralSecurity"),
    secrets: common("secrets"),
    duplication: {
      ...common("duplication"),
      threshold: 5,
      settings: DEFAULT_DUPLICATION_SETTINGS,
    },
    dependencyArchitecture: common("dependencyArchitecture"),
    deadCode: common("deadCode"),
    reactCorrectness: {
      ...common("reactCorrectness"),
      rules: Object.freeze({}),
    },
    reactAccessibility: {
      ...common("reactAccessibility"),
      rules: Object.freeze({}),
      settings: DEFAULT_ACCESSIBILITY_SETTINGS,
    },
    vulnerabilities: {
      ...common("vulnerabilities"),
      onUnavailable: "block",
    },
  };
}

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

function policyPatch(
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

function resolvePolicy(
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

function policyInput(
  checks: NonNullable<ConfigFile["checks"]>,
  checkId: CheckId,
): CheckPolicyInput | undefined {
  return checks[checkId] as CheckPolicyInput | undefined;
}

function formattingInputFields(
  input: CheckPolicyInput | undefined,
): { engine?: FormattingEngine; settings?: unknown } | undefined {
  return typeof input === "object" && input !== null
    ? (input as { engine?: FormattingEngine; settings?: unknown })
    : undefined;
}

function assertFormattingEngineConsistency(file: ConfigFile | undefined): void {
  const root = formattingInputFields(file?.checks?.formatting);
  const rootEngine = root?.engine ?? "managed";
  const rootSettingsExplicit = root?.settings !== undefined;
  for (const override of file?.overrides ?? []) {
    const patch = formattingInputFields(override.checks.formatting);
    if (patch === undefined) continue;
    if (
      patch.engine === "project" &&
      (rootSettingsExplicit || patch.settings !== undefined)
    ) {
      throw new TypeError(
        'Formatting engine "project" cannot inherit managed formatting settings; remove the managed settings first.',
      );
    }
    if (
      rootEngine === "project" &&
      patch.settings !== undefined &&
      patch.engine !== "managed"
    ) {
      throw new TypeError(
        'Managed formatting settings cannot be added to a file scope while the formatting engine is "project".',
      );
    }
  }
}

function emptyOrigins(): MutableCheckPathOrigins {
  return Object.fromEntries(
    CHECK_IDS.map((checkId) => [checkId, {}]),
  ) as MutableCheckPathOrigins;
}

function freezeOrigins(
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

function recordOrigin(
  origins: MutableCheckPathOrigins,
  checkId: CheckId,
  key: string,
  origin: SettingOrigin,
): void {
  origins[checkId][key] = origin;
}

function originForRepository(configPath: string | undefined): SettingOrigin {
  return Object.freeze(
    configPath === undefined
      ? { kind: "repository" as const }
      : { kind: "repository" as const, configPath },
  );
}

function policyOriginKeys(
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

function recordPatchOrigins(
  origins: Record<CheckId, Record<string, SettingOrigin>>,
  checkId: CheckId,
  patch: ResolvedCheckPolicyPatch | undefined,
  origin: SettingOrigin,
): void {
  if (patch === undefined) return;
  for (const key of policyOriginKeys(checkId, patch))
    recordOrigin(origins, checkId, key, origin);
}

function resolveOverrides(
  file: ConfigFile | undefined,
): readonly ResolvedPolicyOverride[] {
  return (file?.overrides ?? []).map((override, index) => {
    const files = Object.freeze([...override.files]);
    const origin: SettingOrigin = Object.freeze({
      kind: "override",
      index,
      files,
    });
    const checks: Partial<Record<CheckId, ResolvedCheckPolicyPatch>> = {};
    const configurationOrigins = emptyOrigins();
    for (const checkId of CHECK_IDS) {
      const input = policyInput(override.checks, checkId);
      if (input !== undefined) {
        checks[checkId] = policyPatch(checkId, input);
        recordPatchOrigins(
          configurationOrigins,
          checkId,
          checks[checkId],
          origin,
        );
      }
    }
    return {
      files,
      ...(override.excludeFiles === undefined
        ? {}
        : { excludeFiles: Object.freeze([...override.excludeFiles]) }),
      checks: Object.freeze(checks),
      configurationOrigins: freezeOrigins(configurationOrigins),
      ...(override.generated === undefined
        ? {}
        : { generated: override.generated }),
    };
  });
}

function resolvePathExclusions(
  file: ConfigFile | undefined,
): readonly PathExclusion[] {
  return (file?.pathExclusions ?? []).map((entry) => {
    const checks = Object.freeze([...entry.checks]);
    if ("syntax" in entry && entry.syntax === "gitignore") {
      return {
        syntax: entry.syntax,
        basePath: entry.basePath,
        ...(entry.generated === undefined
          ? {}
          : { generated: entry.generated }),
        files: Object.freeze([...entry.files]),
        checks,
        reason: entry.reason.trim(),
      };
    }
    return {
      files: Object.freeze(
        entry.files.map((pattern) => pattern.replace(/^(?:\.\/)+/, "")),
      ),
      checks,
      reason: entry.reason.trim(),
    };
  });
}

function profileOrigins(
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

function applyRepositoryPolicies(
  file: ConfigFile | undefined,
  checks: MutableAllCheckPolicies,
  origins: MutableCheckPathOrigins,
  repositoryOrigin: SettingOrigin,
): void {
  for (const checkId of CHECK_IDS) {
    const input =
      file?.checks === undefined
        ? undefined
        : policyInput(file.checks, checkId);
    const patch = input === undefined ? undefined : policyPatch(checkId, input);
    checks[checkId] = resolvePolicy(checkId, checks[checkId], patch);
    recordPatchOrigins(origins, checkId, patch, repositoryOrigin);
  }
}

function resolveReporting(
  file: ConfigFile | undefined,
): ResolvedConfig["reporting"] {
  const reporting = file?.reporting;
  return Object.freeze({
    diagnosticMessages: reporting?.diagnosticMessages ?? "contextual",
    projectEslintMessages: reporting?.projectEslintMessages ?? "redacted",
    sourceExcerpts: reporting?.sourceExcerpts ?? "interactive",
    terminalFindingLimit: reporting?.terminalFindingLimit ?? 25,
    temporaryReportMaxAge: reporting?.temporaryReportMaxAge ?? "24h",
    agentGuidance: normalizeAgentGuidance(reporting?.agentGuidance),
  });
}

function resolveResources(
  file: ConfigFile | undefined,
): ResolvedConfig["resources"] {
  const git = file?.resources?.git;
  return Object.freeze({
    ...(git?.softTimeout === undefined
      ? {}
      : { gitSoftTimeout: git.softTimeout }),
    ...(git?.hardTimeout === undefined
      ? {}
      : { gitHardTimeout: git.hardTimeout }),
    ...(git?.outputLimitBytes === undefined
      ? {}
      : { gitOutputLimitBytes: git.outputLimitBytes }),
  });
}

export function resolveConfig(
  file: ConfigFile | undefined,
  configPath?: string,
): ResolvedConfig {
  assertFormattingEngineConsistency(file);

  const profile = file?.profile ?? "recommended";
  const checks = baseChecks(profile);
  const configurationOrigins = profileOrigins(checks, profile);

  const mutableChecks = checks as unknown as Record<
    CheckId,
    ResolvedCheckPolicy
  >;
  applyRepositoryPolicies(
    file,
    mutableChecks,
    configurationOrigins,
    originForRepository(configPath),
  );

  const resolved: ResolvedConfig = {
    schemaVersion: 1,
    profile,
    checks: Object.freeze(checks),
    overrides: resolveOverrides(file),
    pathExclusions: resolvePathExclusions(file),
    reporting: resolveReporting(file),
    resources: resolveResources(file),
    configurationOrigins: freezeOrigins(configurationOrigins),
    failOnIncomplete: file?.failOnIncomplete ?? true,
  };

  assertProjectEslintConfiguration(resolved);
  return configPath === undefined ? resolved : { ...resolved, configPath };
}
