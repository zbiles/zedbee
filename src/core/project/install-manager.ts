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

interface FoundManager {
  readonly manager: InstallManager;
  readonly classicYarn: boolean;
}

/** The manager installing a workspace: that of the root which lists it, or its
 * own, or else its nearest parent's. */
export function projectInstallManager(
  project: DiscoveredWorkspace,
  projects: readonly DiscoveredWorkspace[],
  paths: ReadonlySet<string>,
) {
  const { listedBy, manifest, relativeRoot } = project;
  const managerOf = (directory: string): FoundManager | undefined => {
    const declared = projects.find(
      (candidate) => candidate.relativeRoot === directory,
    )?.manifest.packageManager;
    const manager =
      namedPackageManager(declared ?? "") ??
      MANAGER_FILES.find(([filename]) =>
        paths.has(posix.join(directory, filename)),
      )?.[1];
    return manager === undefined
      ? undefined
      : {
          manager,
          classicYarn:
            manager === "yarn" && usesClassicYarn(declared, directory, paths),
        };
  };
  // A lockfile inside a listed workspace is a leftover: the root's counts.
  const root =
    manifest.packageManager === undefined && listedBy !== undefined
      ? [listedBy]
      : [];
  let found: FoundManager | undefined;
  for (const folder of [...root, relativeRoot, ...parentFolders(relativeRoot)])
    found ??= managerOf(folder);
  const { manager, classicYarn } = found ?? {
    manager: "npm",
    classicYarn: false,
  };
  return {
    manager,
    classicYarn,
    workspaceRoot: isWorkspaceRoot(project, manager, paths),
  };
}

/** The folders around one, nearest first, up to the repository's root. */
function parentFolders(folder: string): readonly string[] {
  const parents: string[] = [];
  while (folder !== ".") {
    folder = posix.dirname(folder);
    parents.push(folder);
  }
  return parents;
}
