import { initFileChange } from "../../../../shared/file-change.js";
import { hookFile } from "../../data/hook-files.js";
import {
  hasZedbeeScanCommand,
  refreshManagedHookBody,
} from "../managers/husky.js";
import { updateSimpleGitHooksManifest } from "../managers/simple-git-hooks.js";
import type { HookIntegration } from "./integration.js";
import { managerActivation } from "./manager-activation.js";

export const simpleGitHooksIntegration: HookIntegration = {
  async detects({ manifest, dependencies }) {
    return (
      manifest?.["simple-git-hooks"] !== undefined ||
      dependencies.has("simple-git-hooks")
    );
  },

  async integrate(repositoryRoot, commands) {
    const file = await hookFile(repositoryRoot, "package.json");
    if (file === undefined)
      throw new Error("simple-git-hooks integration requires package.json.");
    return Object.freeze({
      hook: "simple-git-hooks",
      activation: await managerActivation({
        root: repositoryRoot,
        manager: "simple-git-hooks",
        installCommand: "npx --no-install simple-git-hooks",
        invokesZedbee: (source, name) =>
          hasZedbeeScanCommand(source, name) &&
          refreshManagedHookBody(source, commands[name]) === source,
      }),
      change: initFileChange(
        "package.json",
        file.contents,
        updateSimpleGitHooksManifest(
          updateSimpleGitHooksManifest(file.contents, commands["pre-commit"]),
          commands["pre-merge-commit"],
          "pre-merge-commit",
        ),
        file.mode,
      ),
    });
  },
};
