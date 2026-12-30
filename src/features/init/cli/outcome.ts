import { jsonDocument } from "../../../shared/json-document.js";
import { Environment } from "../../../shared/settings/environment.js";
import {
  publicProposal,
  renderInteractiveResult,
  renderText,
} from "../domain/presentation.js";
import type { InitProposal } from "../contract/types.js";
import type { applyInitProposal } from "../domain/apply-proposal.js";
import type { InitRun } from "./run.js";

/** Saves the prompted telemetry choice. Returns false only if saving failed. */
export function saveTelemetryChoice(
  run: InitRun,
  proposal: InitProposal,
): boolean {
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
export interface InitOutcome {
  readonly proposal: InitProposal;
  readonly confirmed: boolean;
  readonly result: Awaited<ReturnType<typeof applyInitProposal>>;
}

export function writeInitOutput(run: InitRun, outcome: InitOutcome): void {
  const { options, io, canPrompt } = run;
  const { proposal, confirmed, result } = outcome;
  if (options.format === "json") {
    io.writeStdout(
      jsonDocument("init", 0, {
        applied: result.applied,
        files: result.files,
        rolledBack: result.rolledBack,
        proposal: publicProposal(proposal),
      }),
    );
  } else if (canPrompt) {
    io.writeStdout(renderInteractiveResult(confirmed, proposal));
  } else {
    io.writeStdout(renderText(proposal, result.applied));
  }
}

export function reportInitSummary(run: InitRun, outcome: InitOutcome): void {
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
