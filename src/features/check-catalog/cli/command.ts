import { jsonDocument } from "../../../shared/json-document.js";
import { Environment } from "../../../shared/settings/environment.js";
import { deliverDashboard, useStaticDashboard } from "../../reports/index.js";
import type { CheckDescription } from "../contract/description.js";
import { loadConfigFromIndex } from "../../../core/configuration/git-config.js";
import { unstagedConfigPath } from "../../../core/configuration/unstaged-config.js";
import { displayRepositoryPath } from "../../../shared/display-text.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import { GitClient } from "../../../core/git/client.js";
import { captureSelectedIndexComparison } from "../../../core/git/comparison/selected.js";
import { terminalColorEnabled } from "../../../shared/text/style.js";
import { inspectConfiguredChecks } from "../domain/inspection.js";
import { reportChecksFailure } from "./failure.js";
import {
  resolveFormattingEngines,
  configuresEngine,
} from "../domain/engines.js";
import { describeCheck } from "../domain/check-description.js";
import type {
  ChecksCommandResult,
  ChecksCommandOptions,
  ChecksCommandDependencies,
  ChecksDescriptionContext,
} from "../domain/contract.js";
import { renderText } from "./text.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import type { CommandIO } from "../../../shared/command/command-io.js";

const DEFAULT_DEPENDENCIES: ChecksCommandDependencies = {
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  loadConfig: (repositoryRoot, configPath, git) =>
    loadConfigFromIndex(repositoryRoot, git, configPath),
  inspectChecks: inspectConfiguredChecks,
  unstagedConfigPath,
  captureIndexComparison: captureSelectedIndexComparison,
};

async function inspectSelectedChecks(
  repositoryRoot: string,
  configPath: string | undefined,
  dependencies: ChecksCommandDependencies,
) {
  const bootstrap = new GitClient(repositoryRoot);
  const selected = await dependencies.captureIndexComparison?.(bootstrap);
  try {
    const git = selected?.bind(bootstrap) ?? bootstrap;
    const config = await dependencies.loadConfig(
      repositoryRoot,
      configPath,
      git,
    );
    const applicability = await dependencies.inspectChecks(
      repositoryRoot,
      config,
      git,
    );
    return { config, applicability };
  } finally {
    await selected?.cleanup();
  }
}

async function renderDashboard(
  checks: readonly CheckDescription[],
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  const { runInkChecks } = await import("../ui/dashboard.js");
  await runInkChecks(checks, options);
}

async function writeChecks(
  result: ChecksCommandResult,
  options: ChecksCommandOptions,
  io: CommandIO,
  dependencies: ChecksCommandDependencies,
): Promise<void> {
  const writeText = () =>
    io.writeStdout(
      renderText(
        result,
        terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
      ),
    );
  if (options.format === "json") {
    io.writeStdout(jsonDocument("checks", 0, result));
  } else if (useStaticDashboard(options.format, io)) {
    await deliverDashboard(
      () =>
        (dependencies.renderDashboard ?? renderDashboard)(result.checks, {
          width: io.width,
          color: options.color && !new Environment(io.env).noColor,
        }),
      writeText,
    );
  } else writeText();
}

/** Someone who just edited the settings would otherwise see the old ones. */
async function noteUnstagedSettings(
  repositoryRoot: string,
  configPath: string | undefined,
  io: CommandIO,
  dependencies: ChecksCommandDependencies,
): Promise<void> {
  const path = await dependencies
    .unstagedConfigPath?.(
      repositoryRoot,
      new GitClient(repositoryRoot),
      configPath,
    )
    .catch(() => undefined);
  if (path !== undefined)
    io.writeStderr(
      `Changes to ${displayRepositoryPath(path)} are not staged, so they are not used here. Stage the file to use them.\n`,
    );
}

export async function executeChecksCommand(
  options: ChecksCommandOptions,
  io: CommandIO,
  dependencies: ChecksCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<ChecksCommandResult> {
  let repositoryRoot: string | undefined;
  try {
    repositoryRoot = await dependencies.resolveRepositoryRoot(options.cwd);
    const { config, applicability } = await inspectSelectedChecks(
      repositoryRoot,
      options.configPath,
      dependencies,
    );
    const engineVersions = new Map<string, string>();
    const context: ChecksDescriptionContext = {
      config,
      applicability,
      engineVersions,
      formatting: await resolveFormattingEngines({
        repositoryRoot,
        config,
        selectedFormatting: applicability.selectedFormatting,
        engineVersions,
        dependencies,
      }),
      lintUsesProject: configuresEngine(config, "lint", "project"),
    };
    const checks = Object.freeze(
      CHECK_IDS.map((id) => describeCheck(id, context)),
    );
    const result = Object.freeze({ exitCode: 0 as const, checks });
    await writeChecks(result, options, io, dependencies);
    return result;
  } catch (error) {
    reportChecksFailure(error, io);
    return Object.freeze({ exitCode: 2, checks: Object.freeze([]) });
  } finally {
    if (repositoryRoot !== undefined)
      await noteUnstagedSettings(
        repositoryRoot,
        options.configPath,
        io,
        dependencies,
      );
  }
}
