import { defined } from "../../shared/defined.js";
import {
  resolveHookCommand,
  HookInstallationError,
} from "../../features/hooks/index.js";
import { Environment } from "../../shared/settings/environment.js";
import { projectInstallTargets } from "../../setup/install-project.js";
import { DEFAULT_DEPENDENCIES } from "./default-dependencies.js";
import type { InitRun } from "./run.js";

type HookCommandResolution =
  | { readonly cancelled: true }
  | { readonly cancelled: false; readonly hookCommand: string | undefined };

/** Finds the command hooks run, offering to install Zedbee when it is missing. */
export async function resolveInitHookCommand(
  run: InitRun,
): Promise<HookCommandResolution> {
  const { options, io, dependencies, repositoryRoot, canPrompt } = run;
  if (options.hook === "none")
    return { cancelled: false, hookCommand: undefined };
  const resolveCommand = dependencies.resolveHookCommand ?? resolveHookCommand;
  try {
    return {
      cancelled: false,
      hookCommand: await resolveCommand(repositoryRoot),
    };
  } catch (error) {
    if (
      !canPrompt ||
      !(error instanceof HookInstallationError) ||
      error.projectRoots.length === 0
    )
      throw error;
    const targets = await projectInstallTargets(
      repositoryRoot,
      error.projectRoots,
    );
    if (targets.length === 0) throw error;
    const installed = await (
      dependencies.installProject ?? DEFAULT_DEPENDENCIES.installProject!
    )(repositoryRoot, targets, {
      width: io.width,
      color: options.color && !new Environment(io.env).noColor,
      animations: options.animations,
      ...defined({ signal: options.signal }),
    });
    if (!installed) return { cancelled: true };
    return {
      cancelled: false,
      hookCommand: await resolveCommand(repositoryRoot),
    };
  }
}
