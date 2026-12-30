import { renderInitFailure } from "../../setup/presentation.js";
import { buildInitSelectionOptions } from "../../setup/selection-policy.js";
import { formatInitProposal } from "../../setup/format-proposal.js";
import { createInitProposal } from "../../setup/proposal.js";
import { applyInitProposal } from "../../setup/apply-proposal.js";
import { DEFAULT_DEPENDENCIES } from "./default-dependencies.js";
import type {
  InitCommandDependencies,
  InitCommandOptions,
  InitRun,
} from "./run.js";
import { resolveInitHookCommand } from "./hook-command.js";
import { prepareInit } from "./preparation.js";
import { promptForInitProposal } from "./confirmation.js";
import {
  type InitOutcome,
  saveTelemetryChoice,
  writeInitOutput,
  reportInitSummary,
} from "./outcome.js";
import type { CommandIO } from "../shared/command-io.js";

export async function executeInitCommand(
  options: InitCommandOptions,
  io: CommandIO,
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
