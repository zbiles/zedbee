import type { PathExclusion } from "../config/schema.js";
import type { CheckId, ProfileId } from "../config/schema.js";
import type { FormattingSettings } from "../checks/prettier/settings.js";
import type { ImportedFormattingOverride } from "../checks/prettier/project-types.js";
import type { Environment } from "../inspection/types.js";
import type { ModificationOptions } from "jsonc-parser";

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
  readonly capture?: import("../checks/prettier/project-import-capture.js").ImportCaptureProvenance;
}

export type InitHookChoice =
  | "auto"
  | "tracked"
  | "repository"
  | "husky"
  | "lefthook"
  | "simple-git-hooks"
  | "custom"
  | "raw"
  | "none";

export type ResolvedHookChoice = Exclude<
  InitHookChoice,
  "auto" | "tracked" | "repository"
>;
export type InitOsvUnavailable = "block" | "warn";

export const OSV_NETWORK_DISCLOSURE =
  "Online vulnerability checks send package names, exact versions, and ecosystem identifiers to api.osv.dev; source code and file hashes are not sent.";

/** jsonc-parser edit options used for every `.zedbeerc.jsonc` edit made by init. */
export const INIT_JSONC_EDIT_OPTIONS: ModificationOptions = {
  formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
};

export interface InitHookActivation {
  readonly status: "active" | "pending" | "not-requested";
  readonly message: string;
  readonly interactiveMessage?: string;
  readonly remediation?: string;
  readonly runtimeTracking?: "ordinary" | "partial" | "tracked";
  readonly worktreeSupport?: boolean;
  readonly notices?: readonly string[];
  readonly staging?: string;
  readonly stagingDetails?: Readonly<{
    intro: string;
    commands: readonly string[];
    prepareScript: boolean;
  }>;
}

export interface InitNetworkCheck {
  readonly id: "vulnerabilities";
  readonly usesNetwork: boolean;
  readonly disclosure: string;
  readonly onUnavailable: InitOsvUnavailable;
}

export interface InitFileChange {
  readonly relativePath: string;
  /** Internal validated destination for Git metadata outside a linked worktree. */
  readonly absolutePath?: string;
  readonly before: string | null;
  readonly after: string;
  readonly beforeHash: string | null;
  readonly afterHash: string;
  readonly diff: string;
  readonly mode: number;
}

export interface InitProposal {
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
  readonly files: readonly InitFileChange[];
}

export interface CreateInitProposalOptions {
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
  /** Nested project roots that receive generated engine overrides. */
  readonly formattingProjectRoots?: readonly string[];
  /** Whether the repository root itself runs the project engine. */
  readonly formattingRootProject?: boolean;
  readonly projectPrettierTrustRoots?: readonly string[];
  readonly projectPrettierTrustConfirmed?: boolean;
  readonly projectPrettierRevokeRoots?: readonly string[];
  readonly executableEvaluatedConfigs?: readonly ExecutableEvaluatedConfig[];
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
