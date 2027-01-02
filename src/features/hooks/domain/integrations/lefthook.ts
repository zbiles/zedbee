import {
  DEFAULT_LEFTHOOK_FILE,
  LEFTHOOK_OTHER_FILES,
} from "#src/features/hooks/contract/hook-paths.js";
import {
  existingLefthookFile,
  hookFile,
} from "#src/features/hooks/data/hook-files.js";
import { commandsToAdd } from "./commands-to-add.js";
import {
  hasZedbeeLefthookConfig,
  updateLefthookConfig,
} from "../managers/lefthook.js";
import { hasLefthookRunCommand } from "../state.js";
import { changedFile } from "#src/features/hooks/data/hook-files.js";
import type { HookIntegration } from "./integration.js";
import { managerActivation } from "./manager-activation.js";

/** Lefthook uses one file, so a second one could replace the project's hooks. */
async function assertAlreadyConfigured(
  root: string,
  path: string,
): Promise<void> {
  const contents = (await hookFile(root, path))?.contents ?? "";
  if (hasZedbeeLefthookConfig(contents, "pre-commit", path)) return;
  throw commandsToAdd(
    `Zedbee can only edit Lefthook files written in YAML, and this repository uses ${path}.`,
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
