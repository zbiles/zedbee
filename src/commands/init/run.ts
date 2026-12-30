import type { CheckId } from "../../core/catalog/check-ids.js";
import type { ProfileId } from "../../core/configuration/profile-ids.js";
import type { InitHookChoice } from "../../features/hooks/index.js";
import type { RepositoryInspection } from "../../core/project/types.js";
import type { EnvironmentVariables } from "../../shared/settings/environment.js";
import type { ProjectInstallTarget } from "../../setup/install-project.js";
import type { InitSelection } from "../../setup/selection-policy.js";
import type {
  InitWorkflowChoice,
  InitOsvUnavailable,
  InitFormattingChoice,
  InitFormattingScope,
  InitProposal,
  EvaluatedExecutableImports,
} from "../../setup/types.js";
import type { TelemetrySummary } from "../../features/telemetry/index.js";
import type { CommandIO } from "../../shared/command/command-io.js";
import type { InitPromptOptions } from "./screens/prompt-options.js";

export interface InitCommandOptions {
  readonly telemetrySummary?: (value: TelemetrySummary) => void;
  readonly cwd: string;
  readonly profile?: ProfileId;
  readonly hook: InitHookChoice;
  readonly checks?: readonly CheckId[];
  readonly workflow?: InitWorkflowChoice;
  readonly osvUnavailable?: InitOsvUnavailable;
  readonly formatting?: InitFormattingChoice;
  readonly formattingScope?: InitFormattingScope;
  readonly trustProjectPrettier?: boolean;
  readonly eslintEngine?: "managed" | "project";
  readonly trustProjectEslint?: boolean;
  readonly allowProjectEslintMessages?: boolean;
  readonly diagnosticMessages?: "contextual" | "source-free";
  readonly yes: boolean;
  readonly format: "text" | "json";
  readonly color: boolean;
  readonly animations: boolean;
  readonly signal?: AbortSignal;
}

/** Work the setup screens ask for while the user makes choices. */
export interface InitPromptCallbacks {
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  readonly evaluateExecutableImport?:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly prepareReview?: (proposal: InitProposal) => Promise<InitProposal>;
}

export interface InitCommandDependencies {
  installProject?(
    repositoryRoot: string,
    targets: readonly ProjectInstallTarget[],
    options: InitPromptOptions & { readonly signal?: AbortSignal },
  ): Promise<boolean>;
  resolveHookCommand?(repositoryRoot: string): Promise<string>;
  readTelemetryPreference?(env: EnvironmentVariables): boolean;
  saveTelemetryPreference?(env: EnvironmentVariables, enabled: boolean): void;
  resolveRepositoryRoot(cwd: string): Promise<string>;
  inspect(repositoryRoot: string): Promise<RepositoryInspection>;
  confirm(
    proposal: InitProposal,
    options: InitPromptOptions,
    callbacks: InitPromptCallbacks,
  ): Promise<false | InitProposal>;
}

/** What every step of one init invocation shares. */
export interface InitRun {
  readonly options: InitCommandOptions;
  readonly io: CommandIO;
  readonly dependencies: InitCommandDependencies;
  readonly repositoryRoot: string;
  /** True when this invocation may ask questions in the terminal. */
  readonly canPrompt: boolean;
}
