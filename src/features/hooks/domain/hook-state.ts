import { HookInstallationError } from "../contract/installation-error.js";
import { DEFAULT_LEFTHOOK_FILE, HOOK_PATHS } from "../contract/hook-paths.js";
import {
  existingLefthookFile,
  existingSimpleGitHooksFile,
} from "../data/hook-files.js";
import { readHookData } from "../data/read-hook-data.js";
import { trackedRuntimePolicy } from "./install.js";
import { shellQuote } from "./installed-command.js";
import { hasZedbeeScanCommand } from "./managers/husky.js";
import { readHuskyHook } from "./managers/husky-state.js";
import {
  hasZedbeeLefthookConfig,
  mentionsZedbeeScan,
} from "./managers/lefthook.js";
import { hasZedbeeSimpleGitHooksConfig } from "./managers/simple-git-hooks.js";
import { hasLefthookRunCommand } from "./state.js";
import { inspectHookMaintenance } from "./update-notice.js";
import { isAbsolute, join, resolve } from "node:path";
import { gitHookPath, hooksPathForAdvice } from "../data/git-hook-state.js";

/** What Git would do on the next commit, in words a user can act on. */
interface HookState {
  readonly status: "pass" | "warning";
  readonly message: string;
  readonly remediation?: string;
}

type HuskyPreCommit = NonNullable<
  Awaited<ReturnType<typeof inspectHookMaintenance>>["huskyPreCommit"]
>;

interface HuskySetup {
  readonly root: string;
  readonly huskyOptedOut: boolean;
  /** Git's hooks path is the relative dispatcher directory Husky installs. */
  readonly relativeHusky: boolean;
  readonly trackedAdvice: string;
}

async function inactiveDispatcherState({
  root,
  trackedAdvice,
}: HuskySetup): Promise<HookState | undefined> {
  const state = await readHuskyHook(
    root,
    join(root, HOOK_PATHS.huskyRuntimePreCommit),
    "pre-commit",
  );
  if (state?.source !== undefined && state.verification === "inactive")
    return {
      status: "warning",
      message:
        "The Husky dispatcher is missing or inactive; commits may skip hooks.",
      remediation: trackedAdvice,
    };
  return undefined;
}

async function huskyPreCommitState(
  huskyPreCommit: HuskyPreCommit,
  { root, huskyOptedOut, relativeHusky, trackedAdvice }: HuskySetup,
): Promise<HookState> {
  const owner = huskyPreCommit.shared ? "shared Husky" : "Husky";
  if (huskyPreCommit.active && !huskyPreCommit.shared) {
    if (relativeHusky) {
      const policy = await trackedRuntimePolicy(root);
      if (policy !== "tracked")
        return {
          status: "warning",
          message: `The Husky hook is active here, but its dispatcher runtime is ${policy === "partial" ? "only partially tracked" : "not tracked"}; fresh worktrees may accept commits without running Swarm.`,
          remediation: trackedAdvice,
        };
    }
  }
  return huskyPreCommit.active
    ? {
        status: "pass",
        message: `The ${owner} pre-commit hook invokes Zedbee.`,
      }
    : {
        status: "warning",
        message: huskyOptedOut
          ? "Husky is explicitly disabled in this environment."
          : `The ${owner} pre-commit hook does not invoke Zedbee.`,
        ...(huskyOptedOut
          ? {}
          : {
              remediation: huskyPreCommit.shared
                ? "Run zedbee init in the main checkout to add Zedbee to the shared hook."
                : "Run zedbee init to add Zedbee to the existing hook.",
            }),
      };
}

/** A package.json nobody can read configures no hook. */
function manifestInvokesZedbee(manifest: string): boolean {
  try {
    return hasZedbeeSimpleGitHooksConfig(manifest);
  } catch (error) {
    if (error instanceof HookInstallationError) return false;
    throw error;
  }
}

async function readPreCommitSources(root: string) {
  const hookPath = await gitHookPath(root, "pre-commit");
  const lefthookPath =
    (await existingLefthookFile(root)) ?? DEFAULT_LEFTHOOK_FILE;
  const simpleGitHooksPath = await existingSimpleGitHooksFile(root);
  const [installedHook, huskyHook, lefthook, simpleGitHooks] =
    await Promise.all([
      readHookData(hookPath, true),
      readHookData(join(root, HOOK_PATHS.huskyPreCommit)),
      readHookData(join(root, lefthookPath)),
      readHookData(join(root, simpleGitHooksPath ?? "package.json")),
    ]);
  return {
    installedHook,
    huskyHook,
    lefthook,
    lefthookPath,
    simpleGitHooksConfigured:
      simpleGitHooks !== undefined &&
      (simpleGitHooksPath === undefined
        ? manifestInvokesZedbee(simpleGitHooks)
        : mentionsZedbeeScan(simpleGitHooks)),
  };
}

/** Classifies the hook Git would run when Husky does not own it. */
function preCommitSourcesState({
  installedHook,
  huskyHook,
  lefthook,
  lefthookPath,
  simpleGitHooksConfigured,
}: Awaited<ReturnType<typeof readPreCommitSources>>): HookState {
  if (
    installedHook !== undefined &&
    hasZedbeeScanCommand(installedHook, "pre-commit")
  ) {
    return {
      status: "pass",
      message: "The active pre-commit path invokes Zedbee.",
    };
  }
  const lefthookConfigured =
    lefthook !== undefined &&
    hasZedbeeLefthookConfig(lefthook, "pre-commit", lefthookPath);
  if (
    lefthookConfigured &&
    installedHook !== undefined &&
    hasLefthookRunCommand(installedHook)
  ) {
    return {
      status: "pass",
      message:
        "The active Lefthook pre-commit path invokes the configured Zedbee command.",
    };
  }
  if (lefthookConfigured) {
    return {
      status: "warning",
      message: "Zedbee is configured but is not active in Git (Lefthook).",
      remediation:
        "After reviewing the project tooling, run lefthook install to activate the configured hook.",
    };
  }
  if (simpleGitHooksConfigured) {
    return {
      status: "warning",
      message:
        "Zedbee is configured but is not active in Git (simple-git-hooks).",
      remediation:
        "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate the configured hook.",
    };
  }
  if (installedHook !== undefined || huskyHook !== undefined) {
    return {
      status: "warning",
      message: "A pre-commit hook exists but does not invoke Zedbee.",
      remediation: "Run zedbee init to add Zedbee to the existing hook.",
    };
  }
  return {
    status: "warning",
    message: "No active Zedbee pre-commit hook is installed.",
    remediation: "Run zedbee init to configure a hook.",
  };
}

/** Whether commits here run Zedbee, and what to do when they do not. */
export async function inspectHookState(
  root: string,
  huskyOptedOut: boolean,
): Promise<HookState> {
  const { hookUpdate, huskyPreCommit, installedCliCommand } =
    await inspectHookMaintenance(root, huskyOptedOut);
  const configuredPath = await hooksPathForAdvice(root);
  const relativeHusky =
    !isAbsolute(configuredPath) &&
    resolve(root, configuredPath) === resolve(root, HOOK_PATHS.huskyRuntime);
  const cliPath = installedCliCommand?.[1];
  const cli = cliPath === undefined ? "zedbee" : `node ${shellQuote(cliPath)}`;
  const trackedAdvice = `Run the repository's normal Husky setup here. Where supported, run ${cli} init --hook tracked, then review and commit the indicated files.`;
  const setup: HuskySetup = {
    root,
    huskyOptedOut,
    relativeHusky,
    trackedAdvice,
  };
  if (
    !huskyOptedOut &&
    relativeHusky &&
    (hookUpdate === undefined ||
      hookUpdate.code === "HUSKY_DISPATCHER_INACTIVE")
  ) {
    const inactive = await inactiveDispatcherState(setup);
    if (inactive !== undefined) return inactive;
  }
  if (hookUpdate !== undefined) {
    return {
      status: "warning",
      message: hookUpdate.message,
      remediation: hookUpdate.remediation,
    };
  }
  if (huskyPreCommit !== undefined)
    return huskyPreCommitState(huskyPreCommit, setup);
  return preCommitSourcesState(await readPreCommitSources(root));
}
