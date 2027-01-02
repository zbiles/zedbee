import { resolve } from "node:path";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { CapturedDependencies } from "#src/core/checks/cache/captured-dependencies.js";
import { packageName } from "#src/core/checks/project/package-name.js";

/** Whether checking the workspace would need a package that is not installed. */
export function mayNeedInstallation(
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): boolean {
  const dependencies = new CapturedDependencies({ repositoryRoot });
  const isInstalledIn = (folder: string, name: string) =>
    dependencies.fileExists(
      resolve(repositoryRoot, folder, "node_modules", name, "package.json"),
    );
  return workspace.dependencyDeclarations.some(
    ({ name, section }) =>
      section !== "optionalDependencies" &&
      packageName(name) === name &&
      !isInstalledIn(workspace.relativeRoot, name) &&
      !isInstalledIn(".", name) &&
      dependencies.failure() === undefined,
  );
}
