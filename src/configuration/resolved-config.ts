import type { AgentGuidance } from "./agent-guidance.js";
import type { AccessibilitySettings } from "./checks/accessibility.js";
import type { DuplicationSettings } from "./checks/duplication.js";
import type {
  FormattingEngine,
  FormattingSettings,
} from "./checks/formatting.js";
import type { CONFIG_VERSION } from "./config-version.js";
import type { ProfileId } from "./profile-ids.js";
import type { CheckId } from "../catalog/check-ids.js";
import type {
  EslintRuleConfiguration,
  ResolvedConfigurationOrigins,
} from "./settings-definition.js";

export type CheckSeverity = "off" | "warn" | "error";
export type CheckTiming = "relevant" | "always";
export type DiagnosticMessagePolicy = "contextual" | "source-free";
export type SourceExcerptPolicy = "never" | "interactive" | "always";
export type TerminalFindingLimit = number | "all";

export interface ResolvedReportingPolicy {
  readonly messages: DiagnosticMessagePolicy;
  readonly projectEslintMessages: "redacted" | "full";
  readonly source: SourceExcerptPolicy;
  readonly terminalFindingLimit: TerminalFindingLimit;
  readonly temporaryReportMaxAge: string;
  readonly agentGuidance: AgentGuidance;
}

export interface ResolvedGitPolicy {
  readonly warnAfter?: string;
  readonly timeout?: string;
  readonly maxOutputBytes?: number;
}

export interface ResolvedCheckPolicyBase {
  severity: CheckSeverity;
  when: CheckTiming;
}

export interface ResolvedFormattingPolicy extends ResolvedCheckPolicyBase {
  engine: FormattingEngine;
  settings: Readonly<FormattingSettings>;
}

export interface ResolvedDuplicationPolicy extends ResolvedCheckPolicyBase {
  threshold: number;
  settings: Readonly<DuplicationSettings>;
}

export interface ResolvedRulePolicy extends ResolvedCheckPolicyBase {
  rules: Readonly<Record<string, EslintRuleConfiguration>>;
}

export interface ResolvedAccessibilityPolicy extends ResolvedRulePolicy {
  settings: Readonly<AccessibilitySettings>;
}

export interface ResolvedLintPolicy extends ResolvedRulePolicy {
  engine: "managed" | "project";
  typeInformation: "required" | "when-available";
}

export interface ResolvedComplexityPolicy extends ResolvedCheckPolicyBase {
  max: number;
  blockWorsening: boolean;
}

export interface ResolvedCheckPolicies {
  readonly formatting: ResolvedFormattingPolicy;
  readonly lint: ResolvedLintPolicy;
  readonly types: ResolvedCheckPolicyBase;
  readonly cyclomaticComplexity: ResolvedComplexityPolicy;
  readonly readabilityComplexity: ResolvedComplexityPolicy;
  readonly structuralSecurity: ResolvedCheckPolicyBase;
  readonly secrets: ResolvedCheckPolicyBase;
  readonly duplication: ResolvedDuplicationPolicy;
  readonly dependencyArchitecture: ResolvedCheckPolicyBase;
  readonly deadCode: ResolvedCheckPolicyBase & {
    readonly entryPoints?: readonly string[];
  };
  readonly reactCorrectness: ResolvedRulePolicy;
  readonly reactAccessibility: ResolvedAccessibilityPolicy;
  readonly vulnerabilities: ResolvedCheckPolicyBase & {
    onUnavailable: "block" | "warn";
  };
}

export type ResolvedCheckPolicy = ResolvedCheckPolicies[CheckId];

export type ResolvedCheckPolicyPatch = Readonly<
  Partial<ResolvedCheckPolicyBase> & {
    readonly entryPoints?: readonly string[];
    readonly max?: number;
    readonly threshold?: number;
    readonly blockWorsening?: boolean;
    readonly onUnavailable?: "block" | "warn";
    readonly engine?: FormattingEngine;
    readonly settings?:
      | Partial<FormattingSettings>
      | Partial<DuplicationSettings>
      | AccessibilitySettings;
    readonly rules?: Readonly<Record<string, EslintRuleConfiguration>>;
    readonly typeInformation?: "required" | "when-available";
  }
>;

export interface ResolvedPolicyOverride {
  readonly files: readonly string[];
  readonly excludeFiles?: readonly string[];
  readonly checks: Readonly<Partial<Record<CheckId, ResolvedCheckPolicyPatch>>>;
  readonly configurationOrigins: ResolvedConfigurationOrigins;
  /** Authorship marker carried for repeat setup; never part of policy merging. */
  readonly generated?: "prettier-copy" | "prettier-engine" | "prettier-scope";
}

export interface PathExclusion {
  readonly syntax?: "gitignore";
  readonly basePath?: string;
  readonly generated?: "prettier-copy";
  readonly files: readonly string[];
  readonly checks: readonly CheckId[];
  readonly reason: string;
}

export interface ResolvedConfig {
  readonly schemaVersion: typeof CONFIG_VERSION;
  readonly profile: ProfileId;
  readonly checks: Readonly<ResolvedCheckPolicies>;
  readonly overrides: readonly ResolvedPolicyOverride[];
  readonly exclusions: readonly PathExclusion[];
  readonly reporting: Readonly<ResolvedReportingPolicy>;
  readonly git: Readonly<ResolvedGitPolicy>;
  readonly configurationOrigins: ResolvedConfigurationOrigins;
  readonly failOnIncomplete: boolean;
  readonly configPath?: string;
}
