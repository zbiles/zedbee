import type { ImportCaptureProvenance } from "../../../checks/prettier/project-import-capture.js";
import type { ProfileId } from "../../../core/configuration/profile-ids.js";
import type {
  ResolvedHookChoice,
  InitHookChoice,
  InitHookActivation,
} from "../../hooks/index.js";
import type { InitFileChange } from "../../../shared/file-change.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import type { FormattingSettings } from "../../../core/configuration/checks/formatting.js";
import type { ImportedFormattingOverride } from "../../../checks/prettier/project-types.js";
import type { Environment } from "../../../core/project/types.js";

export type InitWorkflowChoice = "github" | "none";

export type InitFormattingScope = "projects" | "repository";

export type InitFormattingChoice = "copy" | "project" | "managed" | "off";

export interface InitFormattingImport {
  readonly pathExclusions?: readonly PathExclusion[];
  readonly settings: Partial<FormattingSettings>;
  readonly overrides: readonly ImportedFormattingOverride[];
  readonly limitations: readonly string[];
}

/** Supported imported values and the exact configuration bytes they came from. */
export interface EvaluatedExecutableImports {
  readonly imported: InitFormattingImport;
  readonly evaluatedConfigs: readonly ExecutableEvaluatedConfig[];
}

/** Data-only detection summary; never grants or executes anything. */
export interface InitFormattingDetection {
  readonly projectRoot: string;
  readonly version?: string;
  readonly status: "available" | "missing" | "unsupported";
  readonly executableConfig: boolean;
  readonly configPaths: readonly string[];
  /** Package specifier when package.json#prettier is a shared-config string. */
  readonly sharedConfig?: string;
}

/** Working-copy bytes an executable-config evaluation was bound to. */
export interface ExecutableEvaluatedConfig {
  readonly path: string;
  readonly sha256: string;
  /** Bounded repository + dependency input inventory captured before execution. */
  readonly capture?: ImportCaptureProvenance;
}

export type InitOsvUnavailable = "block" | "warn";

export const OSV_NETWORK_DISCLOSURE =
  "Online vulnerability checks send package names, exact versions, and ecosystem identifiers to api.osv.dev; source code and file hashes are not sent.";

export interface InitNetworkCheck {
  readonly id: "vulnerabilities";
  readonly usesNetwork: boolean;
  readonly disclosure: string;
  readonly onUnavailable: InitOsvUnavailable;
}

/** What the person chose or confirmed; a proposal repeats it unchanged. */
interface InitChoices {
  readonly eslintEngine?: "managed" | "project";
  readonly eslintConflicts?: readonly string[];
  readonly projectEslintMessages?: "redacted" | "full";
  readonly projectEslintTrustRoots?: readonly string[];
  readonly projectEslintTrustConfirmed?: boolean;
  readonly projectEslintMessagesConfirmed?: boolean;
  readonly formatting?: InitFormattingChoice;
  readonly formattingScope?: InitFormattingScope;
  readonly formattingScopeRoots?: readonly string[];
  readonly formattingImport?: InitFormattingImport;
  readonly formattingDetection?: readonly InitFormattingDetection[];
  /** Every discovered project root that project mode enables. */
  readonly projectPrettierTrustRoots?: readonly string[];
  /** Set only when the executable-code disclosure was separately confirmed. */
  readonly projectPrettierTrustConfirmed?: boolean;
  /** Roots whose local grants a managed/off switch withdraws. */
  readonly projectPrettierRevokeRoots?: readonly string[];
  readonly executableEvaluatedConfigs?: readonly ExecutableEvaluatedConfig[];
}

export interface InitProposal extends InitChoices {
  readonly diagnosticMessages?: "contextual" | "source-free";
  readonly workflow?: InitWorkflowChoice;
  readonly workflowAvailable?: boolean;
  readonly workflowMessage?: string;
  /** Local installation preference, never written to repository configuration. */
  readonly telemetryEnabled?: boolean;
  readonly telemetryDisabledByEnvironment?: boolean;
  readonly repositoryRoot: string;
  readonly profile: ProfileId;
  readonly hook: ResolvedHookChoice;
  readonly hookSelection?: InitHookChoice;
  readonly hookChoices?: readonly InitHookChoice[];
  readonly hooksPathChange?: Readonly<{
    before: string | null;
    after: ".husky/_";
  }>;
  readonly hookActivation: InitHookActivation;
  readonly detectedEnvironments: readonly Environment[];
  readonly recommendedChecks: readonly CheckId[];
  readonly vulnerabilityScanningAvailable: boolean;
  readonly osvUnavailable: InitOsvUnavailable;
  readonly networkChecks: readonly InitNetworkCheck[];
  readonly limitations: readonly string[];
  readonly files: readonly InitFileChange[];
}

export interface CreateInitProposalOptions extends InitChoices {
  readonly diagnosticMessages?: "contextual" | "source-free";
  readonly workflow?: InitWorkflowChoice;
  readonly workflowAvailable?: boolean;
  readonly workflowMessage?: string;
  readonly workflowChange?: InitFileChange;
  readonly schemaReference?: string;
  readonly repositoryRoot: string;
  readonly profile?: ProfileId;
  readonly hook: InitHookChoice;
  readonly checks?: readonly CheckId[];
  readonly changedChecks?: readonly CheckId[];
  readonly osvUnavailable?: InitOsvUnavailable;
  readonly configBefore?: string | null;
  readonly hookChange?: InitFileChange;
  readonly hookChanges?: readonly InitFileChange[] | undefined;
  readonly hooksPathChange?:
    Readonly<{ before: string | null; after: ".husky/_" }> | undefined;
  readonly hookActivation?: InitHookActivation;
  /** Nested project roots that receive generated engine overrides. */
  readonly formattingProjectRoots?: readonly string[];
  /** Whether the repository root itself runs the project engine. */
  readonly formattingRootProject?: boolean;
}

export interface ApplyResult {
  readonly applied: boolean;
  readonly files: readonly string[];
  readonly rolledBack: boolean;
}

export interface ApplyInitDependencies {
  readonly signal?: AbortSignal;
  beforeWrite?(index: number, change: InitFileChange): Promise<void> | void;
}
