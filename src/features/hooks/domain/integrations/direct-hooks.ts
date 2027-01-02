import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { HOOK_PATHS } from "#src/features/hooks/contract/hook-paths.js";
import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import { resolve } from "node:path";
import {
  initFileChange,
  type InitFileChange,
} from "#src/shared/file-change.js";
import { hasHookExecutePermission } from "#src/features/hooks/data/hook-files.js";
import {
  customGitHookPath,
  customHookScriptPath,
} from "#src/features/hooks/data/managers/custom-hook-path.js";
import { updateRawGitHook } from "../managers/raw-git.js";
import { resolveRawGitHookPath } from "#src/features/hooks/data/managers/raw-hook-path.js";
import {
  SCAN_HOOK_NAMES,
  type ScanHookName,
} from "#src/features/hooks/contract/scan-hook-names.js";
import { hookFileAt } from "#src/features/hooks/data/hook-files.js";
import type { InitHookActivation } from "#src/features/hooks/contract/types.js";
import {
  activeDirectly,
  type DetectedHookIntegration,
  type HookCommands,
  type HookIntegration,
} from "./integration.js";

interface HookLocation {
  readonly absolutePath: string;
  readonly relativePath: string;
  /** How the merge hook may refer to the pre-commit hook beside it. */
  readonly preCommitPath: string;
  /** The generated Husky file through which Git runs this script. */
  readonly dispatcher?: string;
}

async function rawHookLocation(
  root: string,
  name: ScanHookName,
): Promise<HookLocation> {
  return {
    absolutePath: await resolveRawGitHookPath(root, name, false),
    relativePath: `.git/hooks/${name}`,
    preCommitPath: HOOK_PATHS.gitPreCommit,
  };
}

async function customHookLocation(
  root: string,
  name: ScanHookName,
): Promise<HookLocation> {
  const gitPath = await customGitHookPath(root, name);
  const absolutePath = await customHookScriptPath(root, name);
  if (gitPath === undefined || absolutePath === undefined)
    throw new HookInstallationError(
      "Git has no core.hooksPath setting, so there are no custom hooks to edit. Rerun zedbee init with --hook auto.",
    );
  const relativePath = relativeRepositoryPath(root, absolutePath);
  return {
    absolutePath,
    relativePath,
    preCommitPath: relativePath.replace(/pre-merge-commit$/u, "pre-commit"),
    ...(gitPath === absolutePath ? {} : { dispatcher: gitPath }),
  };
}

async function directHookChange(
  { absolutePath, relativePath, preCommitPath }: HookLocation,
  command: string,
  name: ScanHookName,
): Promise<InitFileChange> {
  const file = await hookFileAt(absolutePath);
  return initFileChange(
    { relativePath, absolutePath },
    file?.contents ?? null,
    updateRawGitHook(file?.contents, command, name, preCommitPath),
    file?.mode ?? 0o755,
  );
}

async function directActivation(
  hook: "custom" | "raw",
  locations: readonly HookLocation[],
  changes: readonly InitFileChange[],
): Promise<InitHookActivation> {
  const dispatchers = await Promise.all(
    locations.flatMap(({ dispatcher }) =>
      dispatcher === undefined ? [] : [hookFileAt(dispatcher)],
    ),
  );
  if (dispatchers.length > 0)
    return dispatchers.every(
      (file) => file !== undefined && hasHookExecutePermission(file.mode),
    )
      ? activeDirectly(hook)
      : {
          status: "pending",
          message:
            "The hooks are configured, but the Husky files that Git runs are missing or not executable.",
          remediation:
            "Run this repository's normal Husky setup to activate both hooks.",
        };
  const disabled = changes.filter(
    (change) => !hasHookExecutePermission(change.mode),
  );
  return disabled.length === 0
    ? activeDirectly(hook)
    : {
        status: "pending",
        message: "One or more configured hooks need executable permission.",
        remediation: `Make ${disabled.map((change) => change.relativePath).join(" and ")} executable to activate both hooks.`,
      };
}

async function integrateDirectHooks(
  hook: "custom" | "raw",
  locate: (name: ScanHookName) => Promise<HookLocation>,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const locations = await Promise.all(SCAN_HOOK_NAMES.map(locate));
  const changes = await Promise.all(
    SCAN_HOOK_NAMES.map((name, index) =>
      directHookChange(locations[index]!, commands[name], name),
    ),
  );
  return Object.freeze({
    hook,
    change: changes[0]!,
    changes: changes.slice(1),
    activation: await directActivation(hook, locations, changes),
  });
}

/** Hook scripts in the repository's own `.git/hooks`. */
export const rawHooksIntegration: HookIntegration = {
  async detects({ root }) {
    try {
      await resolveRawGitHookPath(root, "pre-commit", false);
      return true;
    } catch {
      return false;
    }
  },
  integrate: (root, commands) =>
    integrateDirectHooks(
      "raw",
      (name) => rawHookLocation(root, name),
      commands,
    ),
};

/** Hook scripts in a tracked `core.hooksPath` that no manager owns. */
export const customHooksIntegration: HookIntegration = {
  /** Throws when Git is configured to run hooks from an unsafe location. */
  async detects({ root }) {
    const custom = await customGitHookPath(root);
    return (
      custom !== undefined &&
      custom !== resolve(root, HOOK_PATHS.huskyPreCommit) &&
      custom !== resolve(root, HOOK_PATHS.huskyRuntimePreCommit)
    );
  },
  integrate: (root, commands) =>
    integrateDirectHooks(
      "custom",
      (name) => customHookLocation(root, name),
      commands,
    ),
};
