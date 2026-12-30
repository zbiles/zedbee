import { useMemo, useState } from "react";
import type { ProfileId } from "../../../core/configuration/profile-ids.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { InitSelection } from "../../../setup/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitFormattingChoice,
  InitFormattingScope,
  InitOsvUnavailable,
  InitProposal,
  InitWorkflowChoice,
} from "../../../setup/types.js";
import type { InitHookChoice } from "../../../features/hooks/index.js";

function useEslintChoices(proposal: InitProposal) {
  const [eslintEngine, setEslintEngine] = useState<
    "managed" | "project" | undefined
  >();
  const [eslintTrust, setEslintTrust] = useState(
    proposal.projectEslintTrustConfirmed === true,
  );
  const [eslintMessages, setEslintMessages] = useState<boolean | undefined>();
  const [eslintMessageTrust, setEslintMessageTrust] = useState(
    proposal.projectEslintMessagesConfirmed === true,
  );
  return {
    eslintEngine,
    setEslintEngine,
    eslintTrust,
    setEslintTrust,
    eslintMessages,
    setEslintMessages,
    eslintMessageTrust,
    setEslintMessageTrust,
  };
}

/** The hook choice, plus what to restore when a hook row is toggled back. */
function useHookChoices(proposal: InitProposal) {
  const [hookSelection, setHookSelection] = useState<InitHookChoice>(
    proposal.hookSelection ?? proposal.hook,
  );
  const [lastHookSelection, setLastHookSelection] = useState<InitHookChoice>(
    () => {
      const initial = proposal.hookSelection ?? proposal.hook;
      return initial === "none"
        ? (proposal.hookChoices?.find((choice) => choice !== "none") ?? "none")
        : initial;
    },
  );
  const [lastRepositorySelection, setLastRepositorySelection] =
    useState<InitHookChoice>(
      hookSelection === "repository" ? "repository" : "tracked",
    );
  return {
    hookSelection,
    setHookSelection,
    lastHookSelection,
    setLastHookSelection,
    lastRepositorySelection,
    setLastRepositorySelection,
  };
}

function useCheckChoices(proposal: InitProposal) {
  const [baseProfile, setBaseProfile] = useState<ProfileId>(proposal.profile);
  const [profileSelected, setProfileSelected] = useState(false);
  const [customized, setCustomized] = useState(false);
  const [selected, setSelected] = useState(
    () => new Set<CheckId>(proposal.recommendedChecks),
  );
  const [osvUnavailable, setOsvUnavailable] = useState<InitOsvUnavailable>(
    proposal.osvUnavailable,
  );
  return {
    baseProfile,
    setBaseProfile,
    profileSelected,
    setProfileSelected,
    customized,
    setCustomized,
    selected,
    setSelected,
    osvUnavailable,
    setOsvUnavailable,
  };
}

function useFormattingChoices(
  proposal: InitProposal,
  projectPrettierTrustStored: boolean | undefined,
) {
  const [scope, setScope] = useState<InitFormattingScope>(
    proposal.formattingScope ?? "repository",
  );
  const [formatting, setFormatting] = useState<
    InitFormattingChoice | undefined
  >(undefined);
  const [projectTrust, setProjectTrust] = useState(
    projectPrettierTrustStored === true ||
      proposal.projectPrettierTrustConfirmed === true,
  );
  const [evaluatedImport, setEvaluatedImport] = useState<
    EvaluatedExecutableImports | undefined
  >(undefined);
  return {
    scope,
    setScope,
    formatting,
    setFormatting,
    projectTrust,
    setProjectTrust,
    evaluatedImport,
    setEvaluatedImport,
  };
}

/** Every choice the setup screen can change, with its setter. */
export function useInitForm(
  proposal: InitProposal,
  projectPrettierTrustStored: boolean | undefined,
) {
  const eslint = useEslintChoices(proposal);
  const [telemetryEnabled, setTelemetryEnabled] = useState(
    proposal.telemetryDisabledByEnvironment !== true &&
      proposal.telemetryEnabled !== false,
  );
  const [focus, setFocus] = useState(0);
  const [workflow, setWorkflow] = useState<InitWorkflowChoice>(
    proposal.workflow ?? "none",
  );
  const checks = useCheckChoices(proposal);
  const hooks = useHookChoices(proposal);
  const formatting = useFormattingChoices(proposal, projectPrettierTrustStored);
  return {
    ...eslint,
    telemetryEnabled,
    setTelemetryEnabled,
    focus,
    setFocus,
    workflow,
    setWorkflow,
    ...checks,
    ...hooks,
    ...formatting,
  };
}

export type InitForm = ReturnType<typeof useInitForm>;

/** The proposal for the current choices, rebuilt only when one changes. */
export function useSelectedProposal(
  proposal: InitProposal,
  proposalForSelection: (selection: InitSelection) => InitProposal,
  form: InitForm,
) {
  const {
    eslintEngine,
    eslintTrust,
    eslintMessages,
    eslintMessageTrust,
    telemetryEnabled,
    baseProfile,
    profileSelected,
    osvUnavailable,
    hookSelection,
    formatting,
    projectTrust,
    evaluatedImport,
    selected,
    scope,
    workflow,
  } = form;
  return useMemo(
    () => ({
      ...proposalForSelection({
        profile: baseProfile,
        ...(profileSelected ? { profileExplicit: true } : {}),
        eslintEngine,
        eslintTrust,
        eslintMessages,
        eslintMessageTrust,
        checks: Object.freeze(CHECK_IDS.filter((check) => selected.has(check))),
        changedChecks: CHECK_IDS.filter(
          (id) => selected.has(id) !== proposal.recommendedChecks.includes(id),
        ),
        osvUnavailable,
        hook: hookSelection,
        formatting,
        projectTrust,
        evaluatedImport,
        scope,
        workflow,
      }),
      telemetryEnabled,
      telemetryDisabledByEnvironment:
        proposal.telemetryDisabledByEnvironment === true,
    }),
    [
      eslintEngine,
      eslintTrust,
      eslintMessages,
      eslintMessageTrust,
      telemetryEnabled,
      proposal.telemetryDisabledByEnvironment,
      proposal.recommendedChecks,
      baseProfile,
      profileSelected,
      osvUnavailable,
      hookSelection,
      formatting,
      projectTrust,
      evaluatedImport,
      proposalForSelection,
      selected,
      scope,
      workflow,
    ],
  );
}

/** Facts about the current choices that both input and rendering need. */
export function deriveInitChoices(
  proposal: InitProposal,
  form: InitForm,
  selectedProposal: InitProposal,
  canEvaluateExecutable: boolean,
) {
  const effectiveEslintEngine =
    form.eslintEngine ?? proposal.eslintEngine ?? "managed";
  const effectiveFormatting: InitFormattingChoice =
    form.formatting ?? proposal.formatting ?? "managed";
  const executableEvaluationAvailable =
    canEvaluateExecutable && effectiveFormatting === "copy";
  const projectTrustRequired =
    effectiveFormatting === "project" && !form.projectTrust;
  const eslintReviewBlocked =
    (selectedProposal.eslintConflicts?.length ?? 0) > 0 ||
    (effectiveEslintEngine === "project" &&
      (!form.eslintTrust ||
        (selectedProposal.projectEslintMessages === "full" &&
          !form.eslintMessageTrust)));
  return {
    effectiveEslintEngine,
    effectiveFormatting,
    executableEvaluationAvailable,
    projectTrustRequired,
    eslintReviewBlocked,
  };
}

export type InitChoices = ReturnType<typeof deriveInitChoices>;
