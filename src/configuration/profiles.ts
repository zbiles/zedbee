import { PROFILE_CHECKS } from "../catalog/check-definitions.js";
import { assertProjectEslintConfiguration } from "./target-policy.js";
import { DEFAULT_ACCESSIBILITY_SETTINGS } from "./checks/accessibility.js";
import {
  CHECK_IDS,
  type CheckId,
  type ConfigFile,
  type ProfileId,
} from "./schema.js";
import type { CheckPolicyInput } from "./schema/checks.js";
import type {
  PathExclusion,
  ResolvedCheckPolicies,
  ResolvedCheckPolicy,
  ResolvedCheckPolicyPatch,
  ResolvedConfig,
  ResolvedPolicyOverride,
} from "./resolved-config.js";
import { normalizeAgentGuidance } from "./agent-guidance.js";
import {
  DEFAULT_FORMATTING_SETTINGS,
  type FormattingEngine,
} from "./checks/formatting.js";
import { DEFAULT_DUPLICATION_SETTINGS } from "./checks/duplication.js";
import type { SettingOrigin } from "./settings-definition.js";
import {
  recordPatchOrigins,
  emptyOrigins,
  freezeOrigins,
  type MutableCheckPathOrigins,
  originForRepository,
  profileOrigins,
} from "./origins.js";
import { policyInput, policyPatch, resolvePolicy } from "./resolve-policy.js";

type MutableCheckPolicies = {
  -readonly [K in keyof ResolvedCheckPolicies]: ResolvedCheckPolicies[K];
};

/** Working copy in which every check key holds the broad union. */
type MutableAllCheckPolicies = Record<CheckId, ResolvedCheckPolicy>;

function baseChecks(profile: ProfileId): MutableCheckPolicies {
  const enabled = PROFILE_CHECKS[profile];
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
