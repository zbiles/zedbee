import { defined } from "../../shared/defined.js";
import { Environment } from "../../shared/settings/environment.js";
import { formatInitProposal } from "../../setup/format-proposal.js";
import { createInitProposal } from "../../setup/proposal.js";
import {
  type InitSelectionContext,
  type InitSelection,
  buildInitSelectionOptions,
} from "../../setup/selection-policy.js";
import type { InitProposal } from "../../setup/types.js";
import { resolveInteractiveHookChoices } from "./hook-choices.js";
import type { InitPreparation } from "./preparation.js";
import type { InitRun } from "./run.js";

/** Asks the user to review the setup. False means they cancelled. */
export async function promptForInitProposal(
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
      ...defined({ signal: options.signal }),
      ...(formatting.allProjectsTrusted
        ? { projectPrettierTrustStored: true }
        : {}),
      color: options.color && !new Environment(io.env).noColor,
      animations: options.animations && !new Environment(io.env).noColor,
    },
    {
      proposalForSelection,
      evaluateExecutableImport: formatting.evaluateForPrompt,
      prepareReview: formatInitProposal,
    },
  );
  return decision === false
    ? { confirmed: false, proposal }
    : { confirmed: true, proposal: await formatInitProposal(decision) };
}
