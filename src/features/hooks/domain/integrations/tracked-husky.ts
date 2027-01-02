import { HOOK_PATHS } from "#src/features/hooks/contract/hook-paths.js";
import {
  initFileChange,
  type InitFileChange,
} from "#src/shared/file-change.js";
import { isRecord } from "#src/shared/is-record.js";
import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { hooksPathValue } from "#src/features/hooks/data/git-hook-state.js";
import { hookFile } from "#src/features/hooks/data/hook-files.js";
import {
  huskyLineEndingChange,
  TRACKED_HUSKY_STAGING,
  TRACKED_HUSKY_STAGING_COMMANDS,
  TRACKED_HUSKY_STAGING_INTRO,
  TRACKED_INSTALL_SCRIPT,
  trackedRuntimeChanges,
  trackedRuntimePolicy,
  validateLocalHookMigration,
} from "../install.js";
import { parseManifest, setManifestText } from "../manifest.js";
import { generatedCliPath, shellQuote } from "../installed-command.js";
import { updateHuskyHook } from "../managers/husky.js";
import { SCAN_HOOK_NAMES } from "#src/features/hooks/contract/scan-hook-names.js";
import type { InitHookActivation } from "#src/features/hooks/contract/types.js";
import { changedFile } from "#src/features/hooks/data/hook-files.js";
import type { DetectedHookIntegration, HookCommands } from "./integration.js";

/**
 * Container builds often install with only package.json copied in, so a missing
 * installer must not fail the install. Works in sh and in cmd.
 */
const TRACKED_PREPARE = `node -e "require('fs').existsSync('${HOOK_PATHS.huskyInstaller}')&&import('./${HOOK_PATHS.huskyInstaller}')"`;

/** package.json with the tracked installer appended to its prepare script. */
function withTrackedPrepare(contents: string): string {
  const data = parseManifest(contents);
  const scripts = data.scripts ?? {};
  if (!isRecord(scripts))
    throw new HookInstallationError(
      "scripts in package.json must be an object.",
    );
  const prepare = scripts.prepare;
  if (prepare !== undefined && typeof prepare !== "string")
    throw new HookInstallationError(
      "scripts.prepare in package.json must be text.",
    );
  return setManifestText(
    contents,
    ["scripts", "prepare"],
    prepare ? `${prepare} && ${TRACKED_PREPARE}` : TRACKED_PREPARE,
  );
}

/** The prepare script and installer that activate hooks after an install. */
async function installerChanges(
  repositoryRoot: string,
): Promise<InitFileChange[]> {
  const manifest = await hookFile(repositoryRoot, "package.json");
  if (manifest === undefined)
    throw new HookInstallationError(
      "Tracked hooks need a package.json in the repository root, because its prepare script activates them. Rerun zedbee init with --hook raw, or let --hook auto choose.",
    );
  const manifestAfter = withTrackedPrepare(manifest.contents);
  const installer = await hookFile(repositoryRoot, HOOK_PATHS.huskyInstaller);
  if (installer !== undefined && installer.contents !== TRACKED_INSTALL_SCRIPT)
    throw new HookInstallationError(
      `Zedbee will not replace the existing ${HOOK_PATHS.huskyInstaller}. Rename it, or rerun zedbee init with --hook raw.`,
    );
  return [
    initFileChange(
      "package.json",
      manifest.contents,
      manifestAfter,
      manifest.mode,
    ),
    initFileChange(
      HOOK_PATHS.huskyInstaller,
      installer?.contents ?? null,
      TRACKED_INSTALL_SCRIPT,
      0o644,
    ),
  ];
}

/** What teammates do after cloning. The prepare script runs in the root only. */
function teammateActivation(command: string): string {
  const cliPath = generatedCliPath(command);
  if (cliPath === undefined || cliPath.startsWith("./node_modules/"))
    return "Teammates activate hooks during normal dependency installation.";
  return `Swarm is installed in a subfolder, so installing dependencies does not activate hooks for teammates. After installing, each teammate runs: node ${shellQuote(cliPath)} hooks install`;
}

function newHuskyActivation(
  shareRuntime: boolean,
  command: string,
): InitHookActivation {
  if (shareRuntime) {
    const teammates = teammateActivation(command);
    return {
      status: "active",
      message: "The proposed tracked hooks activate in this checkout.",
      runtimeTracking: "tracked",
      worktreeSupport: true,
      remediation: `${TRACKED_HUSKY_STAGING}\nCommit the prepare script in package.json too. ${teammates}`,
      stagingDetails: {
        intro: TRACKED_HUSKY_STAGING_INTRO,
        commands: TRACKED_HUSKY_STAGING_COMMANDS,
        prepareScript: true,
        teammates,
      },
    };
  }
  return {
    status: "active",
    message:
      "The hooks activate in this checkout. Run the repository's normal hook setup in each fresh checkout; Git can accept commits without Swarm when dispatchers are missing.",
    runtimeTracking: "ordinary",
    interactiveMessage: "",
  };
}

/**
 * Sets up Husky where no hook manager exists. A shared runtime is committed so
 * worktrees have it; otherwise each checkout installs its own.
 */
export async function newHuskyIntegration(
  repositoryRoot: string,
  commands: HookCommands,
  shareRuntime: boolean,
): Promise<DetectedHookIntegration> {
  const beforePath = await hooksPathValue(repositoryRoot);
  if (
    !shareRuntime &&
    (await trackedRuntimePolicy(repositoryRoot)) !== "untracked"
  )
    throw new HookInstallationError(
      "Repository-only setup cannot safely change an existing tracked Husky runtime.",
    );
  if (beforePath !== null)
    throw new HookInstallationError(
      `Git already runs its hooks from ${beforePath}, and Zedbee will not replace that. Rerun zedbee init with --hook auto to add the scan there.`,
    );
  const changes = await installerChanges(repositoryRoot);
  await validateLocalHookMigration(repositoryRoot);
  for (const name of SCAN_HOOK_NAMES) {
    changes.push(
      await changedFile(
        repositoryRoot,
        `.husky/${name}`,
        (before) =>
          updateHuskyHook(
            before?.replaceAll("\r\n", "\n"),
            commands[name],
            name,
          ),
        0o755,
      ),
    );
  }
  const runtime = await trackedRuntimeChanges(repositoryRoot);
  if (runtime === undefined)
    throw new HookInstallationError(
      "Zedbee will not replace a customized Husky dispatcher. Rerun zedbee init with --hook husky to keep it.",
    );
  if (shareRuntime) changes.push(await huskyLineEndingChange(repositoryRoot));
  changes.push(...runtime);
  return Object.freeze({
    hook: "husky",
    changes,
    hooksPathChange: {
      before: beforePath,
      after: HOOK_PATHS.huskyRuntime,
    },
    activation: newHuskyActivation(shareRuntime, commands["pre-commit"]),
  });
}
