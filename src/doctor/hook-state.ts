import { HOOK_PATHS } from "../hooks/hook-paths.js";
import { HOOKS_PATH_SETTING } from "../hooks/hook-paths.js";
import { isAbsolute, join, resolve } from "node:path";
import { GitClient } from "../core/git/client.js";
import { hasZedbeeScanCommand } from "../hooks/managers/husky.js";
import { readHuskyHook } from "../hooks/managers/husky-state.js";
import { trackedRuntimePolicy } from "../hooks/install.js";
import { shellQuote } from "../hooks/installed-command.js";
import {
  lefthookFilename,
  hasZedbeeLefthookConfig,
} from "../hooks/managers/lefthook.js";
import { readHookData } from "../hooks/read-hook-data.js";
import { hasZedbeeSimpleGitHooksConfig } from "../hooks/managers/simple-git-hooks.js";
import { hasLefthookRunCommand } from "../hooks/state.js";
import { inspectHookMaintenance } from "../hooks/update-notice.js";
import type { Diagnostic } from "./diagnostic-types.js";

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

async function inactiveDispatcherDiagnostic({
  root,
  trackedAdvice,
}: HuskySetup): Promise<Diagnostic | undefined> {
  const state = await readHuskyHook(
    root,
    join(root, HOOK_PATHS.huskyRuntimePreCommit),
    "pre-commit",
  );
  if (state?.source !== undefined && state.verification === "inactive")
    return {
      id: "hook-state",
      status: "warning",
      message:
        "The Husky dispatcher is missing or inactive; commits may skip hooks.",
      remediation: trackedAdvice,
    };
  return undefined;
}

async function huskyPreCommitDiagnostic(
  huskyPreCommit: HuskyPreCommit,
  { root, huskyOptedOut, relativeHusky, trackedAdvice }: HuskySetup,
): Promise<Diagnostic> {
  const owner = huskyPreCommit.shared ? "shared Husky" : "Husky";
  if (huskyPreCommit.active && !huskyPreCommit.shared) {
    if (relativeHusky) {
      const policy = await trackedRuntimePolicy(root);
      if (policy !== "tracked")
        return {
          id: "hook-state",
          status: "warning",
          message: `The Husky hook is active here, but its dispatcher runtime is ${policy === "partial" ? "only partially tracked" : "not tracked"}; fresh worktrees may accept commits without running Swarm.`,
          remediation: trackedAdvice,
        };
    }
  }
  return huskyPreCommit.active
    ? {
        id: "hook-state",
        status: "pass",
        message: `The ${owner} pre-commit hook invokes Zedbee.`,
      }
    : {
        id: "hook-state",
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

async function readPreCommitSources(root: string) {
  const hookOutput = await new GitClient(root).run([
    "rev-parse",
    "--git-path",
    "hooks/pre-commit",
  ]);
  const hookPath = isAbsolute(hookOutput.stdout)
    ? resolve(hookOutput.stdout)
    : resolve(root, hookOutput.stdout);
  const [installedHook, huskyHook, lefthook, manifest] = await Promise.all([
    readHookData(hookPath, true),
    readHookData(join(root, HOOK_PATHS.huskyPreCommit)),
    readHookData(join(root, await lefthookFilename(root))),
    readHookData(join(root, "package.json")),
  ]);
  return { installedHook, huskyHook, lefthook, manifest };
}

/** Classifies the hook Git would run when Husky does not own it. */
function preCommitSourcesDiagnostic({
  installedHook,
  huskyHook,
  lefthook,
  manifest,
}: Awaited<ReturnType<typeof readPreCommitSources>>): Diagnostic {
  if (
    installedHook !== undefined &&
    hasZedbeeScanCommand(installedHook, "pre-commit")
  ) {
    return {
      id: "hook-state",
      status: "pass",
      message: "The active pre-commit path invokes Zedbee.",
    };
  }
  const lefthookConfigured =
    lefthook !== undefined && hasZedbeeLefthookConfig(lefthook);
  if (
    lefthookConfigured &&
    installedHook !== undefined &&
    hasLefthookRunCommand(installedHook)
  ) {
    return {
      id: "hook-state",
      status: "pass",
      message:
        "The active Lefthook pre-commit path invokes the configured Zedbee command.",
    };
  }
  const simpleGitHooksConfigured =
    manifest !== undefined && hasZedbeeSimpleGitHooksConfig(manifest);
  if (lefthookConfigured) {
    return {
      id: "hook-state",
      status: "warning",
      message: "Zedbee is configured but is not active in Git (Lefthook).",
      remediation:
        "After reviewing the project tooling, run lefthook install to activate the configured hook.",
    };
  }
  if (simpleGitHooksConfigured) {
    return {
      id: "hook-state",
      status: "warning",
      message:
        "Zedbee is configured but is not active in Git (simple-git-hooks).",
      remediation:
        "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate the configured hook.",
    };
  }
  if (installedHook !== undefined || huskyHook !== undefined) {
    return {
      id: "hook-state",
      status: "warning",
      message: "A pre-commit hook exists but does not invoke Zedbee.",
      remediation: "Run zedbee init to add Zedbee to the existing hook.",
    };
  }
  return {
    id: "hook-state",
    status: "warning",
    message: "No active Zedbee pre-commit hook is installed.",
    remediation: "Run zedbee init to configure a hook.",
  };
}

export async function hookStateDiagnostic(
  root: string,
  huskyOptedOut: boolean,
): Promise<Diagnostic> {
  const { hookUpdate, huskyPreCommit, installedCliCommand } =
    await inspectHookMaintenance(root, huskyOptedOut);
  const hooksPath = await new GitClient(root).run(
    ["config", "--get", HOOKS_PATH_SETTING],
    { reject: false },
  );
  const configuredPath = hooksPath.stdout.trim();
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
    const inactive = await inactiveDispatcherDiagnostic(setup);
    if (inactive !== undefined) return inactive;
  }
  if (hookUpdate !== undefined) {
    return {
      id: "hook-state",
      status: "warning",
      message: hookUpdate.message,
      remediation: hookUpdate.remediation,
    };
  }
  if (huskyPreCommit !== undefined)
    return huskyPreCommitDiagnostic(huskyPreCommit, setup);
  return preCommitSourcesDiagnostic(await readPreCommitSources(root));
}
