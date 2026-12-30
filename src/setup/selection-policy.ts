import type { CheckId, ProfileId } from "../configuration/schema.js";
import type { DetectedHookIntegration } from "../hooks/integrations/integration.js";
import type { FormattingSetup } from "./prettier/formatter-setup.js";
import type {
  CreateInitProposalOptions,
  EvaluatedExecutableImports,
  InitFormattingChoice,
  InitFormattingScope,
  InitOsvUnavailable,
  InitWorkflowChoice,
} from "./types.js";
import type { InitHookChoice } from "../hooks/types.js";

/** The same selection contract is used by CLI flags and the interactive prompt. */
export interface InitSelection {
  readonly profile: ProfileId;
  readonly profileExplicit?: boolean;
  readonly eslintEngine?: "managed" | "project" | undefined;
  readonly eslintTrust?: boolean | undefined;
  readonly eslintMessages?: boolean | undefined;
  readonly eslintMessageTrust?: boolean | undefined;
  readonly changedChecks?: readonly CheckId[];
  readonly checks?: readonly CheckId[] | undefined;
  readonly osvUnavailable?: InitOsvUnavailable | undefined;
  readonly hook?: InitHookChoice | undefined;
  readonly formatting?: InitFormattingChoice | undefined;
  readonly projectTrust?: boolean | undefined;
  readonly evaluatedImport?: EvaluatedExecutableImports | undefined;
  readonly scope?: InitFormattingScope | undefined;
  readonly workflow?: InitWorkflowChoice | undefined;
}

export interface InitSelectionContext {
  readonly base: Omit<
    CreateInitProposalOptions,
    | "profile"
    | "hook"
    | "hookChange"
    | "hookChanges"
    | "hookActivation"
    | "hooksPathChange"
  >;
  readonly defaults: InitSelection & {
    readonly hook: InitHookChoice;
    readonly scope: InitFormattingScope;
  };
  readonly integrations: ReadonlyMap<InitHookChoice, DetectedHookIntegration>;
  readonly formatting: Pick<
    FormattingSetup,
    "imported" | "detection" | "projectRoots"
  >;
  readonly invocationTrust: boolean;
}

function eslintOptions(
  selection: InitSelection,
): Partial<CreateInitProposalOptions> {
  return {
    ...(selection.eslintEngine === undefined
      ? {}
      : { eslintEngine: selection.eslintEngine }),
    ...(selection.eslintMessages === undefined
      ? {}
      : {
          projectEslintMessages: selection.eslintMessages
            ? ("full" as const)
            : ("redacted" as const),
        }),
    ...(selection.eslintTrust === true
      ? { projectEslintTrustConfirmed: true }
      : {}),
    ...(selection.eslintMessageTrust === true
      ? { projectEslintMessagesConfirmed: true }
      : {}),
  };
}

function hookOptions(integration: DetectedHookIntegration) {
  return {
    hook: integration.hook,
    hookActivation: integration.activation,
    hookChanges: integration.changes,
    hooksPathChange: integration.hooksPathChange,
    ...(integration.change === undefined
      ? {}
      : { hookChange: integration.change }),
  };
}

/** The inputs each formatting choice needs beyond the choice itself. */
function formattingChoiceOptions(
  { formatting: detected, invocationTrust }: InitSelectionContext,
  { formatting, evaluatedImport, projectTrust }: InitSelection,
): Partial<CreateInitProposalOptions> {
  const roots = detected.projectRoots;
  if (formatting === undefined) return {};
  if (formatting === "copy")
    return {
      formatting,
      formattingImport: evaluatedImport?.imported ?? detected.imported,
      ...(evaluatedImport === undefined
        ? {}
        : { executableEvaluatedConfigs: evaluatedImport.evaluatedConfigs }),
    };
  if (formatting === "project")
    return {
      formatting,
      formattingProjectRoots: roots.filter((root) => root !== "."),
      formattingRootProject: roots.includes("."),
      ...(invocationTrust || projectTrust === true
        ? {
            projectPrettierTrustRoots: roots,
            projectPrettierTrustConfirmed: true,
          }
        : {}),
    };
  return {
    formatting,
    ...(roots.length > 0 ? { projectPrettierRevokeRoots: roots } : {}),
  };
}

/** The selection with each unanswered choice filled from the defaults. */
function withDefaults(
  selection: InitSelection,
  defaults: InitSelectionContext["defaults"],
) {
  return {
    ...selection,
    profileExplicit: selection.profileExplicit ?? defaults.profileExplicit,
    eslintEngine: selection.eslintEngine ?? defaults.eslintEngine,
    eslintTrust: selection.eslintTrust ?? defaults.eslintTrust,
    eslintMessages: selection.eslintMessages ?? defaults.eslintMessages,
    eslintMessageTrust:
      selection.eslintMessageTrust ?? defaults.eslintMessageTrust,
    checks: selection.checks ?? defaults.checks,
    osvUnavailable: selection.osvUnavailable ?? defaults.osvUnavailable,
    hook: selection.hook ?? defaults.hook,
    formatting: selection.formatting ?? defaults.formatting,
    projectTrust: selection.projectTrust ?? defaults.projectTrust,
    evaluatedImport: selection.evaluatedImport ?? defaults.evaluatedImport,
    scope: selection.scope ?? defaults.scope,
    workflow: selection.workflow ?? defaults.workflow ?? "none",
  } as const;
}

/** Data-only policy: no discovery, evaluation, persistence or prompt behavior. */
export function buildInitSelectionOptions(
  context: InitSelectionContext,
  selection: InitSelection,
): CreateInitProposalOptions {
  const { profileExplicit, ...chosen } = withDefaults(
    selection,
    context.defaults,
  );
  const integration = context.integrations.get(chosen.hook);
  if (integration === undefined) throw new Error("Invalid hook selection.");
  return {
    ...context.base,
    ...(profileExplicit === false ? {} : { profile: chosen.profile }),
    ...eslintOptions(chosen),
    ...(chosen.checks === undefined ? {} : { checks: chosen.checks }),
    ...(context.defaults.checks !== undefined ||
    selection.changedChecks === undefined
      ? {}
      : { changedChecks: selection.changedChecks }),
    ...(chosen.osvUnavailable === undefined
      ? {}
      : { osvUnavailable: chosen.osvUnavailable }),
    ...hookOptions(integration),
    workflow: chosen.workflow,
    formattingScope: chosen.scope,
    formattingScopeRoots: context.formatting.projectRoots,
    formattingDetection: context.formatting.detection,
    ...formattingChoiceOptions(context, chosen),
  };
}
