import {
  DEFAULT_LEFTHOOK_FILE,
  LEFTHOOK_OTHER_FILES,
} from "../../contract/hook-paths.js";
import { existingLefthookFile, hookFile } from "../../data/hook-files.js";
import { HookInstallationError } from "../command.js";
import { mergeHookCommand, ZEDBEE_COMMAND } from "../managers/husky.js";
import {
  hasZedbeeLefthookConfig,
  updateLefthookConfig,
} from "../managers/lefthook.js";
import { hasLefthookRunCommand } from "../state.js";
import { changedFile } from "../../data/hook-files.js";
import type { HookIntegration } from "./integration.js";
import { managerActivation } from "./manager-activation.js";

/** Lefthook uses one file, so a second one could replace the project's hooks. */
async function assertAlreadyConfigured(
  root: string,
  path: string,
): Promise<void> {
  const contents = (await hookFile(root, path))?.contents ?? "";
  if (hasZedbeeLefthookConfig(contents, "pre-commit", path)) return;
  throw new HookInstallationError(
    `Zedbee can only edit Lefthook files written in YAML, and this repository uses ${path}. Add these commands there, then rerun zedbee init:\npre-commit: ${ZEDBEE_COMMAND}\npre-merge-commit: ${mergeHookCommand(ZEDBEE_COMMAND)}\nUse --hook none to set up everything else first.`,
  );
}

export const lefthookIntegration: HookIntegration = {
  async detects({ root, dependencies }) {
    return (
      dependencies.has("lefthook") ||
      (await existingLefthookFile(root)) !== undefined
    );
  },

  async integrate(repositoryRoot, commands) {
    const relativePath =
      (await existingLefthookFile(repositoryRoot)) ?? DEFAULT_LEFTHOOK_FILE;
    const activation = await managerActivation({
      root: repositoryRoot,
      manager: "lefthook",
      installCommand: "lefthook install",
      invokesZedbee: hasLefthookRunCommand,
    });
    if (LEFTHOOK_OTHER_FILES.includes(relativePath)) {
      await assertAlreadyConfigured(repositoryRoot, relativePath);
      return Object.freeze({ hook: "lefthook", activation });
    }
    return Object.freeze({
      hook: "lefthook",
      activation,
      change: await changedFile(
        repositoryRoot,
        relativePath,
        (before) =>
          updateLefthookConfig(
            updateLefthookConfig(before, commands["pre-commit"]),
            commands["pre-merge-commit"],
            "pre-merge-commit",
          ),
        0o644,
      ),
    });
  },
};
