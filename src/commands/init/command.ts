import {
  Environment,
  type EnvironmentVariables,
} from "../../settings/environment.js";
import { UserDirectories } from "../../settings/directories.js";
import { renderInitFailure } from "../../setup/presentation.js";
import { buildInitSelectionOptions } from "../../setup/selection-policy.js";
import { captureWorkingTreeRegistry } from "../../project/working-tree-registry.js";
import { installProjectDependency } from "../../setup/install-project.js";
import { TelemetryStore } from "../../telemetry/state.js";
import { resolveGitRepositoryRoot } from "../../git/repository-root.js";
import { inspectRepository } from "../../project/inspect-repository.js";
import { formatInitProposal } from "../../setup/format-proposal.js";
import { createInitProposal } from "../../setup/proposal.js";
import { applyInitProposal } from "../../setup/apply-proposal.js";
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

function telemetryStore(env: EnvironmentVariables): TelemetryStore {
  return new TelemetryStore(
    new UserDirectories(new Environment(env)).telemetry,
  );
}

export const DEFAULT_DEPENDENCIES: InitCommandDependencies = {
  async installProject(repositoryRoot, targets, options) {
    const { runProjectInstallPrompt } =
      await import("./screens/install/app.js");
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
    const { runInitPrompt } = await import("./screens/prompt.js");
    return runInitPrompt(
      proposal,
      options,
      proposalForSelection,
      evaluateExecutableImport,
      prepareReview,
    );
  },
};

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
