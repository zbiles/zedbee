import { isInFolder } from "#src/shared/repository-path.js";
import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "#src/core/catalog/supported-eslint-version.js";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { isContainedPath } from "#src/shared/repository-path.js";
import type { SnapshotRegistry } from "#src/core/files/snapshot-registry.js";
import { captureSnapshotRegistry } from "#src/core/files/capture-snapshot-registry.js";
import {
  discoverWorkspaces,
  type DiscoveredWorkspace,
} from "#src/core/project/workspaces.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintInstallation,
} from "#src/features/lint/contract/project/types.js";
import { Lockfiles, type Lockfile } from "./lockfiles.js";
import { readBoundedJsonObject } from "./manifest.js";

interface InstalledPackage {
  readonly manifest: Record<string, unknown>;
  readonly packageRoot: string;
  readonly link: string;
}

/** Resolve only node_modules entries rooted inside this checkout; never Node's ancestor fallback. */
async function installed(
  root: string,
  projectRoot: string,
  name: string,
): Promise<InstalledPackage | undefined> {
  if (
    !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/iu.test(name) ||
    name === "." ||
    name === ".."
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_INCONSISTENT");
  let context = resolve(root, projectRoot);
  while (isContainedPath(root, context)) {
    const physicalContext = await realpath(context).catch(() => undefined);
    if (
      physicalContext !== undefined &&
      !isContainedPath(root, physicalContext)
    )
      throw new ProjectEslintFailureError("PROJECT_ESLINT_LAYOUT_UNSUPPORTED");
    const candidate = join(context, "node_modules", name);
    // Only an absent candidate falls through to the next hoisted level.
    const packageRoot = await realpath(candidate).catch(() => undefined);
    if (packageRoot !== undefined)
      return {
        manifest: await readBoundedJsonObject(
          join(packageRoot, "package.json"),
        ).catch(() => {
          throw new ProjectEslintFailureError(
            "PROJECT_ESLINT_INSTALL_INCONSISTENT",
          );
        }),
        packageRoot,
        link: relativeRepositoryPath(root, candidate),
      };
    if (context === root) break;
    context = dirname(context);
  }
  return undefined;
}

type InstalledDeclaration =
  DiscoveredWorkspace["manifest"]["dependencyDeclarations"][number];

// The mirror reproduces workspace-level/hoisted installations. A nearer
// undeclared node_modules in an imported config directory could otherwise
// select different plugin bytes natively, then disappear from the mirror.
async function assertNoShadowInstallations(
  root: string,
  registry: SnapshotRegistry,
  workspaceRoots: ReadonlySet<string>,
): Promise<void> {
  const directories = registry
    .entries()
    .filter(
      (entry) =>
        entry.targetKind === "directory" &&
        !workspaceRoots.has(entry.repositoryPath),
    )
    .map((entry) => entry.repositoryPath);
  for (
    let start = 0;
    start < directories.length;
    start += LIMITS.concurrency.metadataReads
  ) {
    const shadows = await Promise.all(
      directories
        .slice(start, start + LIMITS.concurrency.metadataReads)
        .map((directory) =>
          lstat(join(root, directory, "node_modules")).then(
            () => true,
            () => false,
          ),
        ),
    );
    if (shadows.includes(true))
      throw new ProjectEslintFailureError("PROJECT_ESLINT_LAYOUT_UNSUPPORTED");
  }
}

/** npm leaves out optional packages for other systems, and some peers. */
function mayBeMissing(
  locked: Record<string, unknown> | undefined,
  { section }: InstalledDeclaration,
): boolean {
  return locked === undefined
    ? section === "peerDependencies"
    : locked.optional === true;
}

function matchesLockfile(
  root: string,
  locked: Record<string, unknown> | undefined,
  { manifest, packageRoot }: InstalledPackage,
): boolean {
  if (locked === undefined) return false;
  return locked.link === true
    ? typeof locked.resolved === "string" &&
        packageRoot === resolve(root, locked.resolved)
    : typeof manifest.version === "string" &&
        manifest.version === locked.version;
}

/**
 * npm already chose a version for each declaration, which overrides, tags and
 * Git addresses can put outside of a range. So only the lockfile is compared:
 * with what the manifest declares, and with what is installed.
 */
async function assertDeclarationInstalled(
  checkoutRoot: string,
  lockfile: Lockfile,
  { relativeRoot }: DiscoveredWorkspace,
  declaration: InstalledDeclaration,
): Promise<void> {
  const { name, section, specifier } = declaration;
  const root = join(checkoutRoot, lockfile.folder);
  const declared = lockfile.entry(relativeRoot)?.[section] as
    Record<string, unknown> | undefined;
  const actual = await installed(
    root,
    posix.relative(lockfile.folder, relativeRoot),
    name,
  );
  if (
    actual === undefined &&
    !mayBeMissing(lockfile.packageFor(relativeRoot, name), declaration)
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
  if (
    declared?.[name] !== specifier ||
    (actual !== undefined &&
      !matchesLockfile(root, lockfile.packages[actual.link], actual))
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_INCONSISTENT");
}

/** Checks the npm installations of one checkout against their lockfiles. */
class InstallationInspector {
  private readonly checked = new Map<Lockfile, Promise<void>>();

  private constructor(
    private readonly root: string,
    private readonly workspaces: readonly DiscoveredWorkspace[],
    private readonly lockfiles: Lockfiles,
  ) {}

  static async open(
    checkoutRoot: string,
    snapshotRoot: string,
  ): Promise<InstallationInspector> {
    const root = await realpath(checkoutRoot);
    const snapshot = await realpath(snapshotRoot);
    const registry = await captureSnapshotRegistry(snapshot);
    const workspaces = await discoverWorkspaces(registry);
    await assertNoShadowInstallations(
      root,
      registry,
      new Set(workspaces.map((workspace) => workspace.relativeRoot)),
    );
    return new InstallationInspector(
      root,
      workspaces,
      new Lockfiles(snapshot, registry),
    );
  }

  async engineFor(projectRoot: string): Promise<ProjectEslintInstallation> {
    const engine = await installed(this.root, projectRoot, "eslint");
    const declared = this.workspaces.some(
      ({ relativeRoot, manifest }) =>
        isInFolder(relativeRoot, projectRoot) &&
        manifest.dependencyDeclarations.some(({ name }) => name === "eslint"),
    );
    if (engine === undefined || !declared)
      throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
    const lockfile = await this.assertInstalled(
      posix.join(engine.link, "../.."),
    );
    await this.assertInstalled(projectRoot);
    if (engine.manifest.version !== SUPPORTED_PROJECT_ESLINT_VERSION)
      throw new ProjectEslintFailureError("PROJECT_ESLINT_VERSION_UNSUPPORTED");
    if (lockfile.entry(engine.link)?.version !== engine.manifest.version)
      throw new ProjectEslintFailureError(
        "PROJECT_ESLINT_INSTALL_INCONSISTENT",
      );
    const entry = await realpath(join(engine.packageRoot, "lib/api.js"));
    if (
      !isContainedPath(engine.packageRoot, entry) ||
      !(await lstat(entry)).isFile()
    )
      throw new ProjectEslintFailureError(
        "PROJECT_ESLINT_INSTALL_INCONSISTENT",
      );
    return { entry, version: SUPPORTED_PROJECT_ESLINT_VERSION };
  }

  /** Checks a folder, and everything else npm installed along with it. */
  private async assertInstalled(folder: string): Promise<Lockfile> {
    const lockfile = await this.lockfiles.governing(folder);
    let checked = this.checked.get(lockfile);
    if (checked === undefined) {
      checked = this.assertMatches(
        lockfile,
        ({ relativeRoot }) =>
          isInFolder(lockfile.folder, relativeRoot) &&
          lockfile.entry(relativeRoot) !== undefined,
      );
      this.checked.set(lockfile, checked);
    }
    await checked;
    if (lockfile.entry(folder) === undefined)
      await this.assertMatches(
        lockfile,
        ({ relativeRoot }) => relativeRoot === folder,
      );
    return lockfile;
  }

  private async assertMatches(
    lockfile: Lockfile,
    includes: (workspace: DiscoveredWorkspace) => boolean,
  ): Promise<void> {
    for (const workspace of this.workspaces.filter(includes))
      for (const declaration of workspace.manifest.dependencyDeclarations)
        await assertDeclarationInstalled(
          this.root,
          lockfile,
          workspace,
          declaration,
        );
  }
}

export function createProjectEslintInstallationResolver(
  checkoutRoot: string,
  snapshotRoot: string,
): (projectRoot: string) => Promise<ProjectEslintInstallation> {
  // Shared only within this invocation. Each project still has its own
  // installation checked, since lockfiles and engines can differ.
  let inspector: Promise<InstallationInspector> | undefined;
  return async (projectRoot) => {
    try {
      inspector ??= InstallationInspector.open(checkoutRoot, snapshotRoot);
      return await (await inspector).engineFor(projectRoot);
    } catch (error) {
      if (error instanceof ProjectEslintFailureError) throw error;
      throw new ProjectEslintFailureError(
        "PROJECT_ESLINT_INSTALL_INCONSISTENT",
      );
    }
  };
}

export async function resolveProjectEslintInstallation(
  checkoutRoot: string,
  projectRoot: string,
  snapshotRoot: string,
): Promise<ProjectEslintInstallation> {
  return createProjectEslintInstallationResolver(
    checkoutRoot,
    snapshotRoot,
  )(projectRoot);
}
