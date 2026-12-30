import {
  Environment,
  type EnvironmentVariables,
} from "../../settings/environment.js";
import { UserDirectories } from "../../settings/directories.js";
import { captureWorkingTreeRegistry } from "../../project/working-tree-registry.js";
import { installProjectDependency } from "../../setup/install-project.js";
import { TelemetryStore } from "../../telemetry/state.js";
import { resolveGitRepositoryRoot } from "../../git/repository-root.js";
import { inspectRepository } from "../../project/inspect-repository.js";
import type { InitCommandDependencies } from "./run.js";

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
