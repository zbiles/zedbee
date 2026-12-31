import { InitRefusalError } from "../contract/refusal.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { readWorkingTreeConfig } from "../../../core/configuration/load-config.js";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import {
  resolveLocalSchemaReference,
  detectHookIntegration,
  type DetectedHookIntegration,
} from "../../hooks/index.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import {
  type GithubWorkflowPreparation,
  prepareGithubWorkflow,
  GithubWorkflowSetupError,
} from "../data/github-workflow.js";
import type { InitRun } from "./run.js";

async function existingConfig(repositoryRoot: string): Promise<string | null> {
  const path = join(repositoryRoot, CONFIG_FILENAME);
  try {
    const state = await lstat(path);
    if (state.isSymbolicLink() || !state.isFile()) {
      throw new InitRefusalError(
        `Zedbee does not edit ${CONFIG_FILENAME}, because it is a link or not a regular file.`,
      );
    }
    return await readWorkingTreeConfig(path);
  } catch (error) {
    if (isFileNotFound(error)) return null;
    throw error;
  }
}

/** The repository state a proposal is built from. */
export interface InitRepositoryState {
  readonly inspection: RepositoryInspection;
  readonly hookCommand: string | undefined;
  readonly hookIntegration: DetectedHookIntegration;
  readonly configBefore: string | null;
  readonly schemaReference: string | undefined;
  readonly workflowPreparation: GithubWorkflowPreparation | undefined;
}

export async function inspectInitRepository(
  run: InitRun,
  hookCommand: string | undefined,
): Promise<InitRepositoryState> {
  const { options, dependencies, repositoryRoot, canPrompt } = run;
  const [inspection, hookIntegration, configBefore, schemaReference] =
    await Promise.all([
      dependencies.inspect(repositoryRoot),
      detectHookIntegration(repositoryRoot, options.hook, hookCommand),
      existingConfig(repositoryRoot),
      resolveLocalSchemaReference(repositoryRoot),
    ]);
  const workflowPreparation =
    canPrompt || options.workflow === "github"
      ? await prepareGithubWorkflow(repositoryRoot, inspection)
      : undefined;
  if (
    options.workflow === "github" &&
    (workflowPreparation?.status === "unsafe" ||
      workflowPreparation?.status === "unsupported")
  )
    throw new GithubWorkflowSetupError(
      workflowPreparation?.message ?? "GitHub workflow setup is unavailable.",
    );
  return {
    inspection,
    hookCommand,
    hookIntegration,
    configBefore,
    schemaReference,
    workflowPreparation,
  };
}
