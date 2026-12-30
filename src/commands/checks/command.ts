import { Environment } from "../../settings/environment.js";
import {
  deliverDashboard,
  useStaticDashboard,
} from "../../reports/static-dashboard.js";
import type { CheckDescription } from "../../checks/contract/description.js";
import { loadConfigFromIndex } from "../../configuration/git-config.js";
import { CHECK_IDS } from "../../configuration/schema.js";
import type { ResolvedConfig } from "../../configuration/resolved-config.js";
import { GitClient } from "../../git/client.js";
import { captureSelectedIndexComparison } from "../../git/comparison/selected.js";
import type { discoverProjectPrettier } from "../../setup/prettier/discovery.js";
import { terminalColorEnabled } from "../../terminal/text/style.js";
import {
  inspectConfiguredChecks,
  type SelectedCheckApplicability,
} from "./inspection.js";
import { reportChecksFailure } from "./failure.js";
import { resolveFormattingEngines, configuresEngine } from "./engines.js";
import {
  describeCheck,
  type ChecksDescriptionContext,
} from "./check-description.js";
import { renderText } from "./text.js";
import { resolveGitRepositoryRoot } from "../shared/repository-root.js";

export type {
  CheckApplicabilityDescription,
  CheckConfigurationDescription,
  CheckDescription,
  EffectiveSettingDescription,
} from "../../checks/contract/description.js";

export type ChecksOutputFormat = "auto" | "text" | "json";

export interface ChecksCommandOptions {
  readonly cwd: string;
  readonly format: ChecksOutputFormat;
  readonly color: boolean;
  readonly configPath?: string;
}

export interface ChecksCommandIO {
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

export interface ChecksCommandResult {
  readonly exitCode: 0 | 2;
  readonly checks: readonly CheckDescription[];
}

export interface ChecksCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  loadConfig(
    repositoryRoot: string,
    configPath: string | undefined,
    git: GitClient,
  ): Promise<ResolvedConfig>;
  inspectChecks(
    repositoryRoot: string,
    config: ResolvedConfig,
    git: GitClient,
  ): Promise<SelectedCheckApplicability>;
  captureIndexComparison?: typeof captureSelectedIndexComparison;
  discoverProjectPrettier?: typeof discoverProjectPrettier;
  renderDashboard?(
    checks: readonly CheckDescription[],
    options: { readonly width: number; readonly color: boolean },
  ): Promise<void>;
}

const DEFAULT_DEPENDENCIES: ChecksCommandDependencies = {
  resolveRepositoryRoot: resolveGitRepositoryRoot,
  loadConfig: (repositoryRoot, configPath, git) =>
    loadConfigFromIndex(repositoryRoot, git, configPath),
  inspectChecks: inspectConfiguredChecks,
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
  const { runInkChecks } = await import("./screens/dashboard.js");
  await runInkChecks(checks, options);
}

async function writeChecks(
  result: ChecksCommandResult,
  options: ChecksCommandOptions,
  io: ChecksCommandIO,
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
    io.writeStdout(JSON.stringify(result, null, 2) + "\n");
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

export async function executeChecksCommand(
  options: ChecksCommandOptions,
  io: ChecksCommandIO,
  dependencies: ChecksCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<ChecksCommandResult> {
  try {
    const repositoryRoot = await dependencies.resolveRepositoryRoot(
      options.cwd,
    );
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
      formatting: await resolveFormattingEngines(
        repositoryRoot,
        config,
        applicability.selectedFormatting,
        engineVersions,
        dependencies,
      ),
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
  }
}
