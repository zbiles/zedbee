import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { initFileChange } from "#src/shared/file-change.js";
import {
  existingSimpleGitHooksFile,
  hookFile,
} from "#src/features/hooks/data/hook-files.js";
import { mentionsZedbeeScan } from "../managers/lefthook.js";
import { commandsToAdd } from "./commands-to-add.js";
import {
  hasZedbeeScanCommand,
  refreshManagedHookBody,
} from "../managers/husky.js";
import { updateSimpleGitHooksManifest } from "../managers/simple-git-hooks.js";
import type {
  DetectedHookIntegration,
  HookIntegration,
} from "./integration.js";
import { managerActivation } from "./manager-activation.js";

const INSTALL_COMMAND = "npx --no-install simple-git-hooks";

/** simple-git-hooks ignores package.json when it has a file of its own. */
async function integrateOwnFile(
  root: string,
  path: string,
): Promise<DetectedHookIntegration> {
  const contents = (await hookFile(root, path))?.contents ?? "";
  if (!mentionsZedbeeScan(contents))
    throw commandsToAdd(
      `This repository keeps its simple-git-hooks commands in ${path}, which Zedbee cannot edit.`,
    );
  return Object.freeze({
    hook: "simple-git-hooks",
    activation: await managerActivation({
      root,
      manager: "simple-git-hooks",
      installCommand: INSTALL_COMMAND,
      invokesZedbee: hasZedbeeScanCommand,
    }),
  });
}

export const simpleGitHooksIntegration: HookIntegration = {
  async detects({ root, manifest, dependencies }) {
    return (
      manifest?.["simple-git-hooks"] !== undefined ||
      dependencies.has("simple-git-hooks") ||
      (await existingSimpleGitHooksFile(root)) !== undefined
    );
  },

  async integrate(repositoryRoot, commands) {
    const ownFile = await existingSimpleGitHooksFile(repositoryRoot);
    if (ownFile !== undefined) return integrateOwnFile(repositoryRoot, ownFile);
    const file = await hookFile(repositoryRoot, "package.json");
    if (file === undefined)
      throw new HookInstallationError(
        "simple-git-hooks setup needs a package.json in the repository root. Rerun zedbee init with --hook auto.",
      );
    return Object.freeze({
      hook: "simple-git-hooks",
      activation: await managerActivation({
        root: repositoryRoot,
        manager: "simple-git-hooks",
        installCommand: INSTALL_COMMAND,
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
