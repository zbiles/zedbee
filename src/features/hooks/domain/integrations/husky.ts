import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { HOOK_PATHS } from "#src/features/hooks/contract/hook-paths.js";
import type { InitFileChange } from "#src/shared/file-change.js";
import { resolveInstalledCliCommand } from "../command.js";
import { hooksPathValue } from "#src/features/hooks/data/git-hook-state.js";
import {
  huskyLineEndingChange,
  TRACKED_HOOK_NAMES,
  trackedRuntimeChanges,
  trackedRuntimeNeedsStaging,
  trackedRuntimePolicy,
  validateLocalHookMigration,
} from "../install.js";
import { shellQuote } from "../installed-command.js";
import { managedUpdateReason, updateHuskyHook } from "../managers/husky.js";
import { managedHookUpdateNotice } from "../notice-messages.js";
import { SCAN_HOOK_NAMES } from "#src/features/hooks/contract/scan-hook-names.js";
import { changedFile, exists } from "#src/features/hooks/data/hook-files.js";
import {
  huskyActivation,
  ordinaryHuskyActivation,
  trackedHuskyActivation,
} from "./husky-activation.js";
import type {
  DetectedHookIntegration,
  HookCommands,
  HookIntegration,
} from "./integration.js";
import { sharedHuskyIntegration } from "./shared-husky.js";
import { sharedHuskyOwner } from "#src/features/hooks/data/managers/shared-owner.js";

/**
 * How setup treats an existing Husky runtime: `refresh` keeps it tracked when
 * it already is, `tracked` commits it, `repository` never touches it.
 */
type HuskyRuntimeMode = "refresh" | "tracked" | "repository";

/** Explicit tracked setup may only replace no hooks path or the tracked one. */
async function assertTrackedHuskyTarget(
  repositoryRoot: string,
  existingPath: string | null,
): Promise<void> {
  if (existingPath !== null && existingPath !== HOOK_PATHS.huskyRuntime)
    throw new HookInstallationError(
      `Git already runs its hooks from ${existingPath}, and Zedbee will not replace that. Rerun zedbee init with --hook auto to add the scan there.`,
    );
  if (existingPath === null) await validateLocalHookMigration(repositoryRoot);
}

function huskyHookChanges(
  repositoryRoot: string,
  normalizeLineEndings: boolean,
  commands: HookCommands,
): Promise<InitFileChange[]> {
  return Promise.all(
    SCAN_HOOK_NAMES.map((name) =>
      changedFile(
        repositoryRoot,
        `.husky/${name}`,
        (before) =>
          updateHuskyHook(
            normalizeLineEndings ? before?.replaceAll("\r\n", "\n") : before,
            commands[name],
            name,
          ),
        0o755,
      ),
    ),
  );
}

function huskyUpdateNotices(
  changes: readonly InitFileChange[],
  command: string,
): string[] {
  return changes.flatMap((change, index) => {
    if (change.before === null) return [];
    const name = SCAN_HOOK_NAMES[index]!;
    const reason = managedUpdateReason(change.before, command, name);
    return reason === undefined
      ? []
      : [managedHookUpdateNotice(name, reason).message];
  });
}

/** The command a person types to run the CLI this repository installed. */
async function displayedCliCommand(repositoryRoot: string): Promise<string> {
  const installation = await resolveInstalledCliCommand(repositoryRoot).catch(
    () => undefined,
  );
  return installation?.[1] === undefined
    ? "zedbee"
    : `node ${shellQuote(installation[1])}`;
}

/** Stock runtime files to write, or `undefined` to leave the runtime alone. */
async function runtimeChangesFor(
  repositoryRoot: string,
  mode: HuskyRuntimeMode,
  policy: "untracked" | "partial" | "tracked",
): Promise<readonly InitFileChange[] | undefined> {
  const runtime =
    mode === "tracked" || (mode === "refresh" && policy === "tracked")
      ? await trackedRuntimeChanges(repositoryRoot).catch(() => undefined)
      : undefined;
  if (mode === "tracked" && runtime === undefined)
    throw new HookInstallationError(
      "Zedbee will not replace a customized Husky dispatcher. Rerun zedbee init with --hook husky to keep it.",
    );
  return runtime;
}

export async function existingHuskyIntegration(
  repositoryRoot: string,
  commands: HookCommands,
  mode: HuskyRuntimeMode,
): Promise<DetectedHookIntegration> {
  const explicitTracked = mode === "tracked";
  const owner = await sharedHuskyOwner(repositoryRoot).catch(() => undefined);
  if (owner !== undefined && !explicitTracked)
    return sharedHuskyIntegration(owner, commands);
  const existingPath = await hooksPathValue(repositoryRoot);
  const policy = await trackedRuntimePolicy(repositoryRoot);
  if (explicitTracked)
    await assertTrackedHuskyTarget(repositoryRoot, existingPath);
  const runtime = await runtimeChangesFor(repositoryRoot, mode, policy);
  const cli = await displayedCliCommand(repositoryRoot);
  const activation = await huskyActivation(repositoryRoot);
  const stageRuntime =
    runtime !== undefined && (await trackedRuntimeNeedsStaging(repositoryRoot));
  const changes = await huskyHookChanges(
    repositoryRoot,
    runtime !== undefined,
    commands,
  );
  const notices = huskyUpdateNotices(changes, commands["pre-commit"]);
  return Object.freeze({
    hook: "husky",
    activation:
      runtime === undefined
        ? ordinaryHuskyActivation(activation, policy, notices, cli)
        : trackedHuskyActivation(
            activation,
            explicitTracked || existingPath === HOOK_PATHS.huskyRuntime,
            stageRuntime,
            notices,
          ),
    ...(explicitTracked && existingPath === null
      ? {
          hooksPathChange: {
            before: null,
            after: HOOK_PATHS.huskyRuntime,
          },
        }
      : {}),
    change: changes[0]!,
    changes: [
      ...changes.slice(1),
      ...(runtime === undefined
        ? []
        : [await huskyLineEndingChange(repositoryRoot), ...runtime]),
    ],
  });
}

export const huskyIntegration: HookIntegration = {
  async detects({ root, dependencies }) {
    const bodies = await Promise.all(
      TRACKED_HOOK_NAMES.map((name) => exists(root, `.husky/${name}`)),
    );
    return bodies.some(Boolean) || dependencies.has("husky");
  },
  integrate: (repositoryRoot, commands) =>
    existingHuskyIntegration(repositoryRoot, commands, "refresh"),
};
