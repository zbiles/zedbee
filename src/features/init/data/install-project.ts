import {
  projectInstallManager,
  type InstallManager,
} from "../../../core/project/install-manager.js";
import { defined } from "../../../shared/defined.js";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { installArguments, installDependency } from "./install-dependency.mjs";
import { ZEDBEE_VERSION } from "../../../shared/package-version.js";
import { captureWorkingTreeRegistry } from "../../../core/project/working-tree-registry.js";
import { discoverWorkspaces } from "../../../core/project/workspaces.js";
import { resolveHookCommand } from "../../hooks/index.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { discoverProjectPrettier } from "../../formatting/index.js";

export interface ProjectInstallTarget {
  readonly projectRoot: string;
  readonly manager: InstallManager;
  readonly args: readonly string[];
  readonly hasPrettier: boolean;
  readonly workspaceRoot?: boolean;
}

export async function projectInstallTargets(
  repositoryRoot: string,
  projectRoots: readonly string[],
): Promise<readonly ProjectInstallTarget[]> {
  const registry = await captureWorkingTreeRegistry(repositoryRoot);
  const [projects, prettier] = await Promise.all([
    discoverWorkspaces(registry),
    discoverProjectPrettier(repositoryRoot),
  ]);
  const paths = new Set(
    registry.entries().map((entry) => entry.repositoryPath),
  );
  return projects
    .filter((project) => projectRoots.includes(project.relativeRoot))
    .map((project) => {
      const { manager, classicYarn, workspaceRoot } = projectInstallManager(
        project,
        projects,
        paths,
      );
      const args = installArguments(
        manager,
        workspaceRoot,
        classicYarn,
        `zedbee@${ZEDBEE_VERSION}`,
      );
      return {
        projectRoot: project.relativeRoot,
        manager,
        args,
        workspaceRoot,
        hasPrettier: prettier.some(
          (found) =>
            found.projectRoot === project.relativeRoot &&
            (found.declaredRange !== undefined || found.configPaths.length > 0),
        ),
      };
    });
}

export async function installProjectDependency(
  repositoryRoot: string,
  target: ProjectInstallTarget,
  signal: AbortSignal,
): Promise<void> {
  const root = await realpath(repositoryRoot);
  const cwd = await realpath(join(root, target.projectRoot));
  if (!isContainedPath(root, cwd)) {
    throw new Error("The selected project folder leaves this repository.");
  }
  const current = (await projectInstallTargets(root, [target.projectRoot]))[0];
  if (current === undefined)
    throw new Error("The selected project folder is no longer available.");
  await installDependency(
    {
      manager: current.manager,
      cwd,
      packageSpec: `zedbee@${ZEDBEE_VERSION}`,
      workspaceRoot: current.workspaceRoot === true,
      signal,
    },
    (command, args, { cancelSignal, ...options }) =>
      execa(command, args, {
        ...options,
        ...defined({ cancelSignal }),
      }),
  );
  await resolveHookCommand(root);
}
