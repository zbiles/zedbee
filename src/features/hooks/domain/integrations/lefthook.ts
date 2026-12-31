import { HOOK_PATHS } from "../../contract/hook-paths.js";
import { lefthookFilename } from "../../data/hook-files.js";
import { updateLefthookConfig } from "../managers/lefthook.js";
import { hasLefthookRunCommand } from "../state.js";
import { changedFile, exists } from "../../data/hook-files.js";
import type { HookIntegration } from "./integration.js";
import { managerActivation } from "./manager-activation.js";

export const lefthookIntegration: HookIntegration = {
  async detects({ root, dependencies }) {
    return (
      (await exists(root, HOOK_PATHS.lefthookYml)) ||
      (await exists(root, HOOK_PATHS.lefthookYaml)) ||
      dependencies.has("lefthook")
    );
  },

  async integrate(repositoryRoot, commands) {
    const relativePath = await lefthookFilename(repositoryRoot);
    return Object.freeze({
      hook: "lefthook",
      activation: await managerActivation({
        root: repositoryRoot,
        manager: "lefthook",
        installCommand: "lefthook install",
        invokesZedbee: hasLefthookRunCommand,
      }),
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
