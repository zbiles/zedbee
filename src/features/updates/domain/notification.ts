import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  Environment,
  type EnvironmentVariables,
} from "../../../shared/settings/environment.js";
import { UserDirectories } from "../../../shared/settings/directories.js";
import { launchBackgroundNode } from "../../../core/platform/background-node.js";
import { canonicalPath } from "../../../core/platform/canonical-path.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { captureWorkingTreeRegistry } from "../../../core/project/working-tree-registry.js";
import { discoverWorkspaces } from "../../../core/project/workspaces.js";
import { owningWorkspace } from "../../../core/project/workspace-owner.js";
import { projectInstallManager } from "../../../core/project/install-manager.js";
import { terminalText } from "../../../shared/text/style.js";
import { isUpdateCacheFresh, readUpdateCache } from "../data/cache.js";
import { updateFromMetadata, type UpdateNotice } from "../contract/metadata.js";

function scheduleRefresh(env: EnvironmentVariables): void {
  launchBackgroundNode(new URL("../worker.js", import.meta.url), env);
}

export function getUpdateNotice(options: {
  env: EnvironmentVariables;
  isTTY: boolean;
  format: string;
  currentVersion: string;
  nodeVersion: string;
  now?: number;
  refresh?: () => void;
}): UpdateNotice | undefined {
  const { env, isTTY, format } = options;
  const environment = new Environment(env);
  if (
    !isTTY ||
    environment.updateChecksDisabled ||
    format === "json" ||
    format === "sarif"
  )
    return undefined;
  try {
    const now = options.now ?? Date.now();
    const cache = readUpdateCache(
      new UserDirectories(environment).updateCache,
      now,
    );
    if (!isUpdateCacheFresh(cache, now)) {
      try {
        (options.refresh ?? (() => scheduleRefresh(env)))();
      } catch {
        /* Optional. */
      }
    }
    if (cache === undefined || now - cache.checkedAt > LIMITS.updates.maxAgeMs)
      return undefined;
    return updateFromMetadata(
      cache.metadata,
      options.currentVersion,
      options.nodeVersion,
    );
  } catch {
    return undefined;
  }
}

const COMMANDS = {
  npm: "npm install --save-dev zedbee@latest",
  pnpm: "pnpm add --save-dev zedbee@latest",
  yarn: "yarn add --dev zedbee@latest",
  bun: "bun add --dev zedbee@latest",
} as const;

function installCommand(
  manager: keyof typeof COMMANDS,
  classicYarn: boolean,
  workspaceRoot: boolean,
): string {
  if (!workspaceRoot) return COMMANDS[manager];
  if (manager === "pnpm")
    return "pnpm add --save-dev --workspace-root zedbee@latest";
  if (manager === "yarn" && classicYarn)
    return "yarn add --dev --ignore-workspace-root-check zedbee@latest";
  return COMMANDS[manager];
}

/** Resolve the declared dependency's owner only when an update is displayed. */
export async function updateCommand(cwd: string): Promise<string> {
  try {
    const root = await canonicalPath(await resolveGitRepositoryRoot(cwd));
    const registry = await captureWorkingTreeRegistry(root);
    const projects = await discoverWorkspaces(registry);
    const declared = projects.filter(({ manifest }) =>
      manifest.dependencyNames.has("zedbee"),
    );
    const current = await canonicalPath(cwd);
    if (!isContainedPath(root, current)) throw new Error("outside checkout");
    const location = relativeRepositoryPath(root, current) || ".";
    const project =
      owningWorkspace(declared, `${location}/`) ??
      (declared.length === 1 ? declared[0] : undefined);
    if (project === undefined) {
      return declared.length === 0
        ? "Update your existing installation of zedbee using the package manager that installed it (no declared project dependency found)."
        : "Multiple projects declare zedbee; update the intended project dependency from its own package directory.";
    }
    const paths = new Set(
      registry.entries().map(({ repositoryPath }) => repositoryPath),
    );
    const { manager, classicYarn, workspaceRoot } = projectInstallManager(
      project,
      projects,
      paths,
    );
    const command = installCommand(manager, classicYarn, workspaceRoot);
    return `In repository directory ${JSON.stringify(project.relativeRoot)}: ${command}`;
  } catch {
    return "Update your existing installation of zedbee using the package manager that installed it (project owner unavailable).";
  }
}

export async function renderUpdateNotice(
  notice: UpdateNotice,
  options: { cwd: string; color: boolean; indent?: boolean },
): Promise<string> {
  const indent = options.indent === true ? " " : "";
  return `\n${indent}${terminalText("UPDATE AVAILABLE", "warning", options.color)}\n${indent}Zedbee ${notice.current} → ${notice.latest}\n${indent}${await updateCommand(options.cwd)}\n`;
}
