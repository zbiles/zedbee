import {
  Environment,
  type EnvironmentVariables,
} from "../../settings/environment.js";
import { UserDirectories } from "../../settings/directories.js";
import { type InitPromptOptions } from "../shared/ink-options.js";
import { hasProjectEslintTrust } from "../../checks/eslint/project/trust.js";
import {
  resolveFormattingSetup,
  type FormattingSetup,
  ProjectPrettierTrustRequiredError,
} from "../../setup/prettier/formatter-setup.js";
import { evaluateExecutableProjectConfigs } from "../../setup/prettier/executable-imports.js";
import {
  publicProposal,
  renderText,
  renderInitFailure,
  renderInteractiveResult,
} from "../../setup/presentation.js";
import {
  buildInitSelectionOptions,
  type InitSelection,
  type InitSelectionContext,
} from "../../setup/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitFormattingChoice,
  InitFormattingScope,
  InitWorkflowChoice,
  InitOsvUnavailable,
  InitProposal,
} from "../../setup/types.js";
import {
  HookInstallationError,
  resolveHookCommand,
  resolveLocalSchemaReference,
} from "../../hooks/command.js";
import { captureWorkingTreeRegistry } from "../../project/working-tree-registry.js";
import {
  installProjectDependency,
  projectInstallTargets,
  type ProjectInstallTarget,
} from "../../setup/install-project.js";
import { TelemetryStore } from "../../telemetry/state.js";
import type { TelemetrySummary } from "../../telemetry/command-run.js";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../../configuration/selection-path.js";
import { readWorkingTreeConfig } from "../../configuration/load-config.js";
import { resolveGitRepositoryRoot } from "../shared/repository-root.js";
import { detectHookIntegration } from "../../hooks/detect.js";
import type { DetectedHookIntegration } from "../../hooks/integrations/integration.js";
import { resolveInteractiveHookChoices } from "./hook-choices.js";
import { inspectRepository } from "../../project/inspect-repository.js";
import type { RepositoryInspection } from "../../project/types.js";
import { parse as parseJsonc } from "jsonc-parser";
import {
  GithubWorkflowSetupError,
  type GithubWorkflowPreparation,
  prepareGithubWorkflow,
} from "../../setup/github-workflow.js";
import { formatInitProposal } from "../../setup/format-proposal.js";
import { createInitProposal } from "../../setup/proposal.js";
import { effectiveInitProfile } from "../../setup/recommended-checks.js";
import type { InitHookChoice } from "../../hooks/types.js";
import { applyInitProposal } from "../../setup/apply-proposal.js";
import type { CheckId, ProfileId } from "../../configuration/schema.js";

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

export interface InitCommandIO {
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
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
    proposalForSelection: (selection: InitSelection) => InitProposal,
    evaluateExecutableImport?: (
      signal: AbortSignal,
    ) => Promise<EvaluatedExecutableImports | undefined>,
    prepareReview?: (proposal: InitProposal) => Promise<InitProposal>,
  ): Promise<false | InitProposal>;
}

function telemetryStore(env: EnvironmentVariables): TelemetryStore {
  return new TelemetryStore(
    new UserDirectories(new Environment(env)).telemetry,
  );
}

const DEFAULT_DEPENDENCIES: InitCommandDependencies = {
  async installProject(repositoryRoot, targets, options) {
    const { runProjectInstallPrompt } =
      await import("./install-project-app.js");
    return runProjectInstallPrompt(targets, options, (target, signal) =>
      installProjectDependency(repositoryRoot, target, signal),
    );
  },
  readTelemetryPreference(env) {
    return telemetryStore(env).read()?.enabled !== false;
  },
  saveTelemetryPreference(env, enabled) {
    telemetryStore(env).setEnabled(enabled);
  },
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  inspect: async (root) =>
    inspectRepository(root, {
      registry: await captureWorkingTreeRegistry(root),
    }),
  async confirm(
    proposal,
    options,
    proposalForSelection,
    evaluateExecutableImport,
    prepareReview,
  ) {
    const { runInitPrompt } = await import("./app.js");
    return runInitPrompt(
      proposal,
      options,
      proposalForSelection,
      evaluateExecutableImport,
      prepareReview,
    );
  },
};

async function existingConfig(repositoryRoot: string): Promise<string | null> {
  const path = join(repositoryRoot, CONFIG_FILENAME);
  try {
    const state = await lstat(path);
    if (state.isSymbolicLink() || !state.isFile()) {
      throw new Error("unsafe config");
    }
    return await readWorkingTreeConfig(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function allWorkspacesTrusted(
  repositoryRoot: string,
  projectRoots: readonly string[],
  mode: Parameters<typeof hasProjectEslintTrust>[2],
): Promise<boolean> {
  return (
    projectRoots.length > 0 &&
    (
      await Promise.all(
        projectRoots.map((projectRoot) =>
          hasProjectEslintTrust(repositoryRoot, projectRoot, mode),
        ),
      )
    ).every(Boolean)
  );
}

/** What every step of one init invocation shares. */
interface InitRun {
  readonly options: InitCommandOptions;
  readonly io: InitCommandIO;
  readonly dependencies: InitCommandDependencies;
  readonly repositoryRoot: string;
  /** True when this invocation may ask questions in the terminal. */
  readonly canPrompt: boolean;
}

type HookCommandResolution =
  | { readonly cancelled: true }
  | { readonly cancelled: false; readonly hookCommand: string | undefined };

/** Finds the command hooks run, offering to install Zedbee when it is missing. */
async function resolveInitHookCommand(
  run: InitRun,
): Promise<HookCommandResolution> {
  const { options, io, dependencies, repositoryRoot, canPrompt } = run;
  if (options.hook === "none")
    return { cancelled: false, hookCommand: undefined };
  const resolveCommand = dependencies.resolveHookCommand ?? resolveHookCommand;
  try {
    return {
      cancelled: false,
      hookCommand: await resolveCommand(repositoryRoot),
    };
  } catch (error) {
    if (
      !canPrompt ||
      !(error instanceof HookInstallationError) ||
      error.projectRoots.length === 0
    )
      throw error;
    const targets = await projectInstallTargets(
      repositoryRoot,
      error.projectRoots,
    );
    if (targets.length === 0) throw error;
    const installed = await (
      dependencies.installProject ?? DEFAULT_DEPENDENCIES.installProject!
    )(repositoryRoot, targets, {
      width: io.width,
      color: options.color && !new Environment(io.env).noColor,
      animations: options.animations,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!installed) return { cancelled: true };
    return {
      cancelled: false,
      hookCommand: await resolveCommand(repositoryRoot),
    };
  }
}

/** The repository state a proposal is built from. */
interface InitRepositoryState {
  readonly inspection: RepositoryInspection;
  readonly hookCommand: string | undefined;
  readonly hookIntegration: DetectedHookIntegration;
  readonly configBefore: string | null;
  readonly schemaReference: string | undefined;
  readonly workflowPreparation: GithubWorkflowPreparation | undefined;
}

async function inspectInitRepository(
  run: InitRun,
  hookCommand: string | undefined,
): Promise<InitRepositoryState> {
  const { options, dependencies, repositoryRoot, canPrompt } = run;
  const [inspection, hookIntegration, configBefore, schemaReference] =
    await Promise.all([
      dependencies.inspect(repositoryRoot),
      detectHookIntegration(repositoryRoot, options.hook, hookCommand),
      existingConfig(repositoryRoot),
      resolveLocalSchemaReference(repositoryRoot),
    ]);
  const workflowPreparation =
    canPrompt || options.workflow === "github"
      ? await prepareGithubWorkflow(repositoryRoot, inspection)
      : undefined;
  if (
    options.workflow === "github" &&
    (workflowPreparation?.status === "unsafe" ||
      workflowPreparation?.status === "unsupported")
  )
    throw new GithubWorkflowSetupError(
      workflowPreparation?.message ?? "GitHub workflow setup is unavailable.",
    );
  return {
    inspection,
    hookCommand,
    hookIntegration,
    configBefore,
    schemaReference,
    workflowPreparation,
  };
}

/** Discovered formatting plus what this invocation may do with it. */
interface InitFormattingState {
  readonly setup: FormattingSetup;
  readonly allProjectsTrusted: boolean;
  readonly evaluatedImports: EvaluatedExecutableImports | undefined;
  /** Runs the same evaluation once the user consents in the prompt. */
  readonly evaluateForPrompt:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly scope: InitFormattingScope;
}

function initFormattingScope(
  requested: InitFormattingScope | undefined,
  configBefore: string | null,
  projectRoots: readonly string[],
): InitFormattingScope {
  return (
    requested ??
    (configBefore !== null
      ? (
          parseJsonc(configBefore).overrides as
            Array<{ generated?: string }> | undefined
        )?.some((entry) => entry.generated === "prettier-scope")
        ? "projects"
        : "repository"
      : undefined) ??
    (projectRoots.length > 0 && !projectRoots.includes(".")
      ? "projects"
      : "repository")
  );
}

async function resolveInitFormatting(
  run: InitRun,
  configBefore: string | null,
): Promise<InitFormattingState> {
  const { options, repositoryRoot, canPrompt } = run;
  const formattingSetup = await resolveFormattingSetup(repositoryRoot);
  const allProjectsTrusted =
    formattingSetup.projectRoots.length > 0 &&
    formattingSetup.projectRoots.every((root) =>
      formattingSetup.storedTrustRoots.includes(root),
    );
  // Project mode enables every discovered project; a non-interactive run
  // needs invocation consent or an existing grant for each of them.
  if (
    options.formatting === "project" &&
    !options.trustProjectPrettier &&
    !canPrompt &&
    formattingSetup.projectRoots.some(
      (root) => !formattingSetup.storedTrustRoots.includes(root),
    )
  ) {
    throw new ProjectPrettierTrustRequiredError(formattingSetup.projectRoot);
  }
  // Package.json#prettier string references name a shared configuration
  // package; both executable file forms and shared packages get the same
  // separately consented one-time evaluation. Without consent, the copy
  // keeps its limitation.
  const executableTargets = formattingSetup.executableTargets;
  const evaluatedExecutableImports =
    options.formatting === "copy" &&
    options.trustProjectPrettier &&
    executableTargets.length > 0
      ? await evaluateExecutableProjectConfigs(
          repositoryRoot,
          formattingSetup.imported,
          executableTargets,
          options.signal ?? new AbortController().signal,
        )
      : undefined;
  const evaluateExecutableImportForUi =
    canPrompt && executableTargets.length > 0
      ? (signal: AbortSignal) =>
          evaluateExecutableProjectConfigs(
            repositoryRoot,
            formattingSetup.imported,
            executableTargets,
            options.signal === undefined
              ? signal
              : AbortSignal.any([signal, options.signal]),
          )
      : undefined;
  const effectiveCopyImport =
    evaluatedExecutableImports?.imported ?? formattingSetup.imported;
  if (
    options.formatting === "copy" &&
    !canPrompt &&
    effectiveCopyImport.limitations.length > 0
  ) {
    throw new Error(
      "The settings copy has unresolved limitations and cannot be applied noninteractively.",
    );
  }
  return {
    setup: formattingSetup,
    allProjectsTrusted,
    evaluatedImports: evaluatedExecutableImports,
    evaluateForPrompt: evaluateExecutableImportForUi,
    scope: initFormattingScope(
      options.formattingScope,
      configBefore,
      formattingSetup.projectRoots,
    ),
  };
}

function proposalBaseOptions(
  run: InitRun,
  repository: InitRepositoryState,
): InitSelectionContext["base"] {
  const { options, repositoryRoot } = run;
  const { configBefore, schemaReference, workflowPreparation } = repository;
  const workflowProposalFields = {
    workflow: options.workflow ?? ("none" as InitWorkflowChoice),
    workflowAvailable: workflowPreparation?.status === "available",
    ...(workflowPreparation?.message === undefined
      ? {}
      : { workflowMessage: workflowPreparation.message }),
    ...(workflowPreparation?.change === undefined
      ? {}
      : { workflowChange: workflowPreparation.change }),
  };
  return {
    repositoryRoot,
    ...workflowProposalFields,
    ...(schemaReference === undefined ? {} : { schemaReference }),
    configBefore,
    ...(options.diagnosticMessages === undefined
      ? {}
      : { diagnosticMessages: options.diagnosticMessages }),
  };
}

/** Turns the invocation's flags and stored grants into the starting selection. */
async function resolveInitialSelection(
  run: InitRun,
  repository: InitRepositoryState,
  formatting: InitFormattingState,
): Promise<InitSelection> {
  const { options, repositoryRoot } = run;
  const { inspection, configBefore } = repository;
  const eslintRoots = inspection.workspaces.map(
    ({ relativeRoot }) => relativeRoot,
  );
  const eslintTrustStored = await allWorkspacesTrusted(
    repositoryRoot,
    eslintRoots,
    "execute",
  );
  const eslintMessagesStored = await allWorkspacesTrusted(
    repositoryRoot,
    eslintRoots,
    "messages",
  );

  return {
    profile: effectiveInitProfile(configBefore, options.profile),
    profileExplicit: options.profile !== undefined,
    eslintEngine: options.eslintEngine,
    eslintTrust: options.trustProjectEslint === true || eslintTrustStored,
    eslintMessages:
      options.allowProjectEslintMessages === true ? true : undefined,
    eslintMessageTrust:
      options.allowProjectEslintMessages === true || eslintMessagesStored,
    checks: options.checks,
    osvUnavailable: options.osvUnavailable,
    formatting: options.formatting,
    projectTrust: formatting.allProjectsTrusted,
    evaluatedImport: formatting.evaluatedImports,
    workflow: options.workflow,
  };
}

/** Everything known before the user is asked to confirm. */
interface InitPreparation {
  readonly repository: InitRepositoryState;
  readonly formatting: InitFormattingState;
  readonly initialSelection: InitSelection;
  readonly selectionContext: InitSelectionContext;
}

async function prepareInit(
  run: InitRun,
  hookCommand: string | undefined,
): Promise<InitPreparation> {
  const { options } = run;
  const repository = await inspectInitRepository(run, hookCommand);
  const { hookIntegration } = repository;
  const formatting = await resolveInitFormatting(run, repository.configBefore);
  const base = proposalBaseOptions(run, repository);
  const initialSelection = await resolveInitialSelection(
    run,
    repository,
    formatting,
  );
  const selectionContext: InitSelectionContext = {
    base,
    defaults: {
      ...initialSelection,
      hook: hookIntegration.hook,
      scope: formatting.scope,
    },
    integrations: new Map([[hookIntegration.hook, hookIntegration]]),
    formatting: formatting.setup,
    invocationTrust: options.trustProjectPrettier === true,
  };
  return { repository, formatting, initialSelection, selectionContext };
}

/** Asks the user to review the setup. False means they cancelled. */
async function promptForInitProposal(
  run: InitRun,
  preparation: InitPreparation,
): Promise<{ readonly confirmed: boolean; readonly proposal: InitProposal }> {
  const { options, io, dependencies, repositoryRoot } = run;
  const { repository, formatting, initialSelection, selectionContext } =
    preparation;
  const telemetryDisabledByEnvironment = new Environment(io.env)
    .telemetryDisabled;
  const telemetryEnabled =
    !telemetryDisabledByEnvironment &&
    (dependencies.readTelemetryPreference?.(io.env) ?? true);
  const { integrations, selection, choices, limitations } =
    await resolveInteractiveHookChoices({
      repositoryRoot,
      requested: options.hook,
      detected: repository.hookIntegration,
      hookCommand: repository.hookCommand,
    });
  const interactiveContext: InitSelectionContext = {
    ...selectionContext,
    defaults: { ...selectionContext.defaults, hook: selection },
    integrations,
  };
  const proposalForSelection = (selected: InitSelection): InitProposal => {
    const selectedProposal = createInitProposal(
      repository.inspection,
      buildInitSelectionOptions(interactiveContext, selected),
    );
    return Object.freeze({
      ...selectedProposal,
      telemetryEnabled,
      telemetryDisabledByEnvironment,
      limitations: [...selectedProposal.limitations, ...limitations],
      hookSelection: selected.hook ?? selection,
      ...(choices.length > 1 ? { hookChoices: choices } : {}),
    });
  };
  const proposal = await formatInitProposal(
    proposalForSelection(initialSelection),
  );
  const decision = await dependencies.confirm(
    proposal,
    {
      width: io.width,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(formatting.allProjectsTrusted
        ? { projectPrettierTrustStored: true }
        : {}),
      color: options.color && !new Environment(io.env).noColor,
      animations: options.animations && !new Environment(io.env).noColor,
    },
    proposalForSelection,
    formatting.evaluateForPrompt,
    formatInitProposal,
  );
  return decision === false
    ? { confirmed: false, proposal }
    : { confirmed: true, proposal: await formatInitProposal(decision) };
}

/** Saves the prompted telemetry choice. Returns false only if saving failed. */
function saveTelemetryChoice(run: InitRun, proposal: InitProposal): boolean {
  const { io, dependencies } = run;
  if (
    proposal.telemetryEnabled === undefined ||
    new Environment(io.env).telemetryDisabled
  )
    return true;
  try {
    dependencies.saveTelemetryPreference?.(io.env, proposal.telemetryEnabled);
  } catch {
    io.writeStderr(
      "TELEMETRY_PREFERENCE_SAVE_FAILED: Zedbee setup was applied, but the telemetry preference could not be saved. No setup telemetry was collected. Use zedbee telemetry enable or disable to retry.\n",
    );
    return false;
  }
  return true;
}

/** The outcome of one init run, ready to be reported. */
interface InitOutcome {
  readonly proposal: InitProposal;
  readonly confirmed: boolean;
  readonly result: Awaited<ReturnType<typeof applyInitProposal>>;
}

function writeInitOutput(run: InitRun, outcome: InitOutcome): void {
  const { options, io, canPrompt } = run;
  const { proposal, confirmed, result } = outcome;
  if (options.format === "json") {
    io.writeStdout(
      `${JSON.stringify(
        {
          applied: result.applied,
          files: result.files,
          rolledBack: result.rolledBack,
          proposal: publicProposal(proposal),
        },
        null,
        2,
      )}\n`,
    );
  } else if (canPrompt) {
    io.writeStdout(renderInteractiveResult(confirmed, proposal));
  } else {
    io.writeStdout(renderText(proposal, result.applied));
  }
}

function reportInitSummary(run: InitRun, outcome: InitOutcome): void {
  const { options, canPrompt } = run;
  const { proposal, result } = outcome;
  try {
    options.telemetrySummary?.({
      outcome: result.applied
        ? "completed"
        : canPrompt
          ? "cancelled"
          : "preview",
      profile: proposal.profile,
      hook: proposal.hook,
      check_ids: [...proposal.recommendedChecks],
    });
  } catch {
    /* Metadata observers cannot change setup. */
  }
}

export async function executeInitCommand(
  options: InitCommandOptions,
  io: InitCommandIO,
  dependencies: InitCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<0 | 2> {
  try {
    options.signal?.throwIfAborted();
    const repositoryRoot = await dependencies.resolveRepositoryRoot(
      options.cwd,
    );
    const canPrompt =
      !options.yes &&
      options.format === "text" &&
      io.stdinIsTTY &&
      io.stdoutIsTTY;
    const run: InitRun = {
      options,
      io,
      dependencies,
      repositoryRoot,
      canPrompt,
    };
    const hook = await resolveInitHookCommand(run);
    if (hook.cancelled) {
      io.writeStdout("Zedbee initialization cancelled.\n");
      return 0;
    }
    const preparation = await prepareInit(run, hook.hookCommand);
    let proposal = await formatInitProposal(
      createInitProposal(
        preparation.repository.inspection,
        buildInitSelectionOptions(
          preparation.selectionContext,
          preparation.initialSelection,
        ),
      ),
    );
    let confirmed = options.yes;
    if (canPrompt)
      ({ confirmed, proposal } = await promptForInitProposal(run, preparation));
    options.signal?.throwIfAborted();
    const result = confirmed
      ? await applyInitProposal(
          proposal,
          options.signal === undefined ? {} : { signal: options.signal },
        )
      : { applied: false, files: [] as readonly string[], rolledBack: false };
    const outcome: InitOutcome = { proposal, confirmed, result };
    const preferenceSaved =
      !(result.applied && canPrompt) || saveTelemetryChoice(run, proposal);
    writeInitOutput(run, outcome);
    if (preferenceSaved) reportInitSummary(run, outcome);
    return 0;
  } catch (error) {
    io.writeStderr(renderInitFailure(error));
    return 2;
  }
}

export { parseCheckSelection } from "../../setup/check-selection.js";
