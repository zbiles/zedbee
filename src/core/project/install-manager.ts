import { posix } from "node:path";
import {
  LOCKFILE_MANAGERS,
  namedPackageManager,
  PNPM_WORKSPACE_FILE,
} from "./package-manager.js";
import type { PackageManager } from "./types.js";
import type { DiscoveredWorkspace } from "./workspaces.js";

export type InstallManager = Exclude<PackageManager, "unknown">;

/**
 * Files that show which package manager a folder uses, most certain first. A
 * stray `npm install` leaves an npm lockfile in projects of any other manager,
 * so that one counts only when there is nothing else.
 */
const MANAGER_FILES: readonly (readonly [string, InstallManager])[] = [
  [PNPM_WORKSPACE_FILE, "pnpm"],
  ...Object.entries(LOCKFILE_MANAGERS).filter(
    ([, manager]) => manager !== "npm",
  ),
  ...Object.entries(LOCKFILE_MANAGERS).filter(
    ([, manager]) => manager === "npm",
  ),
];

/** Without a declared version, only newer Yarn leaves its own settings file. */
function usesClassicYarn(
  declared: string | undefined,
  directory: string,
  paths: ReadonlySet<string>,
): boolean {
  return declared === undefined
    ? !paths.has(posix.join(directory, ".yarnrc.yml"))
    : declared.startsWith("yarn@1.");
}

/** pnpm reads its workspaces only from its own file. */
function isWorkspaceRoot(
  { manifest, relativeRoot }: DiscoveredWorkspace,
  manager: InstallManager,
  paths: ReadonlySet<string>,
): boolean {
  return manager === "pnpm"
    ? paths.has(posix.join(relativeRoot, PNPM_WORKSPACE_FILE))
    : manifest.workspacePatterns.length > 0;
}

/** The manager that installs a workspace: its own, or its nearest parent's. */
export function projectInstallManager(
  project: DiscoveredWorkspace,
  projects: readonly DiscoveredWorkspace[],
  paths: ReadonlySet<string>,
) {
  let manager: InstallManager = "npm";
  let classicYarn = false;
  let directory = project.relativeRoot;
  while (true) {
    const declared = projects.find(
      (candidate) => candidate.relativeRoot === directory,
    )?.manifest.packageManager;
    const found =
      namedPackageManager(declared ?? "") ??
      MANAGER_FILES.find(([filename]) =>
        paths.has(posix.join(directory, filename)),
      )?.[1];
    if (found !== undefined) {
      manager = found;
      classicYarn =
        manager === "yarn" && usesClassicYarn(declared, directory, paths);
      break;
    }
    if (directory === ".") break;
    directory = posix.dirname(directory);
  }
  return {
    manager,
    classicYarn,
    workspaceRoot: isWorkspaceRoot(project, manager, paths),
  };
}
