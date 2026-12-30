import { HOOK_PATHS } from "../../contract/hook-paths.js";
import { relativeRepositoryPath } from "../../../../shared/repository-path.js";
import { resolve } from "node:path";
import {
  initFileChange,
  type InitFileChange,
} from "../../../../shared/file-change.js";
import { hasHookExecutePermission } from "../../data/hook-files.js";
import { customGitHookPath } from "../../data/managers/custom-hook-path.js";
import { updateRawGitHook } from "../managers/raw-git.js";
import { resolveRawGitHookPath } from "../../data/managers/raw-hook-path.js";
import {
  SCAN_HOOK_NAMES,
  type ScanHookName,
} from "../../contract/scan-hook-names.js";
import { hookFileAt } from "../../data/hook-files.js";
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
  const absolutePath = await customGitHookPath(root, name);
  if (absolutePath === undefined)
    throw new Error("No tracked Git hooks path is configured.");
  const relativePath = relativeRepositoryPath(root, absolutePath);
  return {
    absolutePath,
    relativePath,
    preCommitPath: relativePath.replace(/pre-merge-commit$/u, "pre-commit"),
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

async function integrateDirectHooks(
  hook: "custom" | "raw",
  locate: (name: ScanHookName) => Promise<HookLocation>,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const changes = await Promise.all(
    SCAN_HOOK_NAMES.map(async (name) =>
      directHookChange(await locate(name), commands[name], name),
    ),
  );
  const disabled = changes.filter(
    (change) => !hasHookExecutePermission(change.mode),
  );
  return Object.freeze({
    hook,
    change: changes[0]!,
    changes: changes.slice(1),
    activation:
      disabled.length === 0
        ? activeDirectly(hook)
        : {
            status: "pending" as const,
            message: "One or more configured hooks need executable permission.",
            remediation: `Make ${disabled.map((change) => change.relativePath).join(" and ")} executable to activate both hooks.`,
          },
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
