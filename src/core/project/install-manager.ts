import { posix } from "node:path";
import {
  LOCKFILE_MANAGERS,
  namedPackageManager,
  PNPM_WORKSPACE_FILE,
} from "./package-manager.js";
import type { PackageManager } from "./types.js";
import type { DiscoveredWorkspace } from "./workspaces.js";

export type InstallManager = Exclude<PackageManager, "unknown">;

/** Files that show which package manager a folder uses. */
const MANAGER_FILES = Object.entries(LOCKFILE_MANAGERS).flatMap(
  ([name, manager]) =>
    name === "pnpm-lock.yaml"
      ? [[name, manager] as const, [PNPM_WORKSPACE_FILE, manager] as const]
      : [[name, manager] as const],
);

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
    const manifest = projects.find(
      (candidate) => candidate.relativeRoot === directory,
    )?.manifest;
    const declared = namedPackageManager(manifest?.packageManager ?? "");
    const lock = MANAGER_FILES.find(([filename]) =>
      paths.has(posix.join(directory, filename)),
    );
    if (declared !== undefined || lock !== undefined) {
      manager = (declared ?? lock![1]) as InstallManager;
      classicYarn = manifest?.packageManager?.startsWith("yarn@1.") === true;
      break;
    }
    if (directory === ".") break;
    directory = posix.dirname(directory);
  }
  const workspaceRoot =
    project.relativeRoot === "." &&
    (project.manifest.workspacePatterns.length > 0 ||
      paths.has(PNPM_WORKSPACE_FILE));
  return { manager, classicYarn, workspaceRoot };
}
