import { defined } from "../../shared/defined.js";
import { posix, relative } from "node:path";
import { compareCodeUnits } from "../../shared/compare.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import { captureSnapshotRegistry } from "../files/capture-snapshot-registry.js";
import { inferEnvironments } from "./environments.js";
import type { ReadHooksResolver } from "./project-data.js";
import {
  detectPackageManager,
  lockfileManager,
  PNPM_WORKSPACE_FILE,
} from "./package-manager.js";
import type { SnapshotRegistry } from "../files/snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../files/snapshot-root.js";
import {
  hasUnsupportedName,
  MANAGED_SOURCE_PATH,
  MANAGED_TYPESCRIPT_PATH,
} from "./source-paths.js";
import type { RepositoryInspection, WorkspaceInspection } from "./types.js";
import {
  physicalWorkspaceOrder,
  workspaceContainsFile,
} from "./workspace-owner.js";
import { type DiscoveredWorkspace, discoverWorkspaces } from "./workspaces.js";

const TSCONFIG_NAME = /^tsconfig.*\.json$/;

function discoverRepositoryFiles(
  registry: SnapshotRegistry,
  matches: (repositoryPath: string) => boolean,
  includeFileSymlinks = false,
): readonly string[] {
  return registry
    .entries()
    .filter(
      (entry) =>
        (entry.kind === "file" ||
          (includeFileSymlinks && entry.kind === "symlink")) &&
        entry.targetKind === "file" &&
        matches(entry.repositoryPath),
    )
    .map(({ repositoryPath }) => normalizeRepositoryPath(repositoryPath))
    .sort(compareCodeUnits);
}

function lockfilesAtProjectRoots(
  lockfiles: readonly string[],
  workspaces: readonly DiscoveredWorkspace[],
): readonly string[] {
  const projectRoots = new Set<string>(["."]);
  for (const workspace of workspaces) {
    projectRoots.add(workspace.relativeRoot);
    projectRoots.add(workspace.canonicalRelativeRoot);
  }
  return lockfiles.filter((path) => projectRoots.has(posix.dirname(path)));
}

/** Refuse links that hide a source, control file or workspace from the scan. */
function assertRequiredPathsAvailable(
  registry: SnapshotRegistry,
  workspaces: readonly DiscoveredWorkspace[],
): void {
  for (const [path, failure] of registry.unavailableSymlinks ?? []) {
    const name = posix.basename(path);
    const required =
      MANAGED_SOURCE_PATH.test(path) ||
      TSCONFIG_NAME.test(name) ||
      name === "package.json" ||
      name === PNPM_WORKSPACE_FILE ||
      lockfileManager(name) !== undefined ||
      workspaces.some(({ relativeRoot, canonicalRelativeRoot }) =>
        [relativeRoot, canonicalRelativeRoot].some(
          (root) =>
            (failure.reason !== "excluded-symlink" &&
              workspaceContainsFile(root, path)) ||
            root === path ||
            root.startsWith(`${path}/`),
        ),
      );
    if (required) throw failure;
  }
}

function fileSymlinkTargets(
  registry: SnapshotRegistry,
  canonicalRoot: string,
): readonly string[] {
  const targets = new Set<string>();
  for (const entry of registry.entries()) {
    if (entry.kind === "symlink" && entry.targetKind === "file")
      targets.add(
        normalizeRepositoryPath(relative(canonicalRoot, entry.canonicalPath)),
      );
  }
  return Object.freeze([...targets].sort(compareCodeUnits));
}

/** Source and tsconfig paths of one workspace, in its declared spelling. */
interface OwnedFiles {
  readonly sourceFiles: string[];
  readonly tsconfigPaths: string[];
}

interface FileOwnership {
  readonly byWorkspace: ReadonlyMap<DiscoveredWorkspace, OwnedFiles>;
  readonly unownedSourceFiles: readonly string[];
}

function assignFilesToWorkspaces(
  workspaces: readonly DiscoveredWorkspace[],
  sourceFiles: readonly string[],
  tsconfigPaths: readonly string[],
): FileOwnership {
  const byWorkspace = new Map<DiscoveredWorkspace, OwnedFiles>(
    workspaces.map((workspace) => [
      workspace,
      { sourceFiles: [], tsconfigPaths: [] },
    ]),
  );
  // Registry members use canonical spellings. Choose the deepest physical
  // project first, then project the path into that declared owner's spelling.
  // Equal physical roots prefer the real declaration, then a stable alias.
  const owners = physicalWorkspaceOrder(workspaces);
  function assign(path: string, kind: keyof OwnedFiles): boolean {
    const owner = owners.find(({ canonicalRelativeRoot }) =>
      workspaceContainsFile(canonicalRelativeRoot, path),
    );
    if (owner === undefined) return false;
    const suffix =
      owner.canonicalRelativeRoot === "."
        ? path
        : path.slice(owner.canonicalRelativeRoot.length + 1);
    byWorkspace.get(owner)![kind].push(posix.join(owner.relativeRoot, suffix));
    return true;
  }
  const unownedSourceFiles = sourceFiles.filter(
    (path) => !assign(path, "sourceFiles"),
  );
  for (const path of tsconfigPaths) assign(path, "tsconfigPaths");
  return { byWorkspace, unownedSourceFiles };
}

/** The closest `tsconfig.json` in a folder above this one. */
function inheritedConfig(
  root: string,
  tsconfigPaths: readonly string[],
): readonly string[] {
  for (let folder = root; folder !== ".";) {
    folder = posix.dirname(folder);
    const path = posix.join(folder, "tsconfig.json");
    if (tsconfigPaths.includes(path)) return [path];
  }
  return [];
}

function freezeWorkspace(workspace: WorkspaceInspection): WorkspaceInspection {
  Object.freeze(workspace.sourceFiles);
  Object.freeze(workspace.tsconfigPaths);
  Object.freeze(workspace.environments);
  Object.freeze(workspace.dependencyDeclarations);
  if (workspace.productionDependencies !== undefined) {
    Object.freeze(workspace.productionDependencies);
  }
  if (workspace.developmentDependencies !== undefined) {
    Object.freeze(workspace.developmentDependencies);
  }
  return Object.freeze(workspace);
}

function inspectWorkspace(
  workspace: DiscoveredWorkspace,
  { sourceFiles, tsconfigPaths }: OwnedFiles,
  allTsconfigPaths: readonly string[],
): WorkspaceInspection {
  const { manifest, relativeRoot, canonicalRelativeRoot } = workspace;
  const inheritsConfig =
    tsconfigPaths.length === 0 &&
    sourceFiles.some((path) => MANAGED_TYPESCRIPT_PATH.test(path));
  return freezeWorkspace({
    ...defined({ name: manifest.name }),
    relativeRoot,
    ...(canonicalRelativeRoot === relativeRoot
      ? {}
      : { canonicalRelativeRoot }),
    manifestPath: workspace.manifestPath,
    sourceFiles,
    tsconfigPaths: inheritsConfig
      ? inheritedConfig(relativeRoot, allTsconfigPaths)
      : tsconfigPaths,
    environments: [...inferEnvironments(workspace, sourceFiles, tsconfigPaths)],
    dependencyDeclarations: manifest.dependencyDeclarations,
    productionDependencies: [...manifest.productionDependencyNames].sort(
      compareCodeUnits,
    ),
    developmentDependencies: [...manifest.developmentDependencyNames].sort(
      compareCodeUnits,
    ),
  });
}

function snapshotOpener(root: string | undefined) {
  return root === undefined
    ? undefined
    : async () => captureSnapshotRegistry(await canonicalizeSnapshotRoot(root));
}

export async function inspectRepository(
  snapshotRoot: string,
  dependencies: {
    registry?: SnapshotRegistry;
    readHooks?: ReadHooksResolver;
    /** The new version, for an old one that may have broken project files. */
    repairedRoot?: string;
    /** The old version, for a new one that may have broken project files. */
    previousRoot?: string;
  } = {},
): Promise<RepositoryInspection> {
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  const registry =
    dependencies.registry ?? (await captureSnapshotRegistry(canonicalRoot));
  const readHooks = dependencies.readHooks ?? (() => undefined);
  const discovered = await discoverWorkspaces(registry, {
    readHooks,
    openRepaired: snapshotOpener(dependencies.repairedRoot),
    openPrevious: snapshotOpener(dependencies.previousRoot),
  });
  assertRequiredPathsAvailable(registry, discovered);
  const sources = discoverRepositoryFiles(registry, (path) =>
    MANAGED_SOURCE_PATH.test(path),
  );
  const unsupportedSourceNames = sources.filter(hasUnsupportedName);
  const tsconfigPaths = discoverRepositoryFiles(
    registry,
    (path) => TSCONFIG_NAME.test(posix.basename(path)),
    true,
  );
  const { byWorkspace, unownedSourceFiles } = assignFilesToWorkspaces(
    discovered,
    sources.filter((path) => !hasUnsupportedName(path)),
    tsconfigPaths,
  );
  const lockfiles = Object.freeze(
    lockfilesAtProjectRoots(
      discoverRepositoryFiles(
        registry,
        (path) => lockfileManager(posix.basename(path)) !== undefined,
      ),
      discovered,
    ),
  );
  const rootWorkspace = discovered.find(
    ({ relativeRoot }) => relativeRoot === ".",
  );
  return Object.freeze({
    snapshotRoot: canonicalRoot,
    fileSymlinkTargets: fileSymlinkTargets(registry, canonicalRoot),
    unownedSourceFiles: Object.freeze(unownedSourceFiles),
    ...(unsupportedSourceNames.length === 0
      ? {}
      : { unsupportedSourceNames: Object.freeze(unsupportedSourceNames) }),
    packageManager: detectPackageManager(
      rootWorkspace?.manifest.packageManager,
      lockfiles,
    ),
    lockfiles,
    workspaces: Object.freeze(
      discovered.map((workspace) =>
        inspectWorkspace(workspace, byWorkspace.get(workspace)!, tsconfigPaths),
      ),
    ),
  });
}
