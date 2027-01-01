import type { CheckDescription } from "../contract/description.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type { unstagedConfigPath } from "../../../core/configuration/unstaged-config.js";
import type { GitClient } from "../../../core/git/client.js";
import type { captureSelectedIndexComparison } from "../../../core/git/comparison/selected.js";
import type { discoverProjectPrettier } from "../../formatting/index.js";
import type { SelectedCheckApplicability } from "./inspection.js";

type ChecksOutputFormat = "auto" | "text" | "json";

export interface ChecksCommandOptions {
  readonly cwd: string;
  readonly format: ChecksOutputFormat;
  readonly color: boolean;
  readonly configPath?: string;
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
  unstagedConfigPath?: typeof unstagedConfigPath;
  listStagedPaths?(git: GitClient): Promise<readonly string[]>;
  captureIndexComparison?: typeof captureSelectedIndexComparison;
  discoverProjectPrettier?: typeof discoverProjectPrettier;
  renderDashboard?(
    checks: readonly CheckDescription[],
    options: { readonly width: number; readonly color: boolean },
  ): Promise<void>;
}

export type EffectiveEngines = NonNullable<
  CheckDescription["effectiveEngines"]
>;

/** The formatting engines the selected files use, and how to summarize them. */
export interface FormattingEngines {
  readonly usesProject: boolean;
  readonly discoveryFailed: boolean;
  readonly effective: EffectiveEngines;
  readonly summary: CheckDescription["engine"];
}

/** What describing each check needs. */
export interface ChecksDescriptionContext {
  readonly config: ResolvedConfig;
  readonly applicability: SelectedCheckApplicability;
  /** Installed package versions already read, by package name. */
  readonly engineVersions: Map<string, string>;
  readonly formatting: FormattingEngines;
  readonly lintUsesProject: boolean;
}
