import { hasProjectEslintTrust } from "../../checks/eslint/project/trust.js";
import { effectiveInitProfile } from "../../setup/recommended-checks.js";
import type {
  InitSelectionContext,
  InitSelection,
} from "../../setup/selection-policy.js";
import type { InitWorkflowChoice } from "../../setup/types.js";
import {
  type InitFormattingState,
  resolveInitFormatting,
} from "./formatting-state.js";
import {
  type InitRepositoryState,
  inspectInitRepository,
} from "./repository-state.js";
import type { InitRun } from "./run.js";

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
export interface InitPreparation {
  readonly repository: InitRepositoryState;
  readonly formatting: InitFormattingState;
  readonly initialSelection: InitSelection;
  readonly selectionContext: InitSelectionContext;
}

export async function prepareInit(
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
