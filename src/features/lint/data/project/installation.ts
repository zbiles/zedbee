import { isRecord } from "../../../../shared/is-record.js";
import { isInFolder } from "../../../../shared/repository-path.js";
import { relativeRepositoryPath } from "../../../../shared/repository-path.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../../core/catalog/supported-eslint-version.js";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { readRegularFile } from "../../../../shared/read-regular-file.js";
import { isContainedPath } from "../../../../shared/repository-path.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../../core/files/capture-snapshot-registry.js";
import {
  discoverWorkspaces,
  type DiscoveredWorkspace,
} from "../../../../core/project/workspaces.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintInstallation,
} from "../../contract/project/types.js";

export async function readBoundedJsonObject(
  path: string,
  maxBytes = LIMITS.files.manifestBytes,
): Promise<Record<string, unknown>> {
  const bytes = await readRegularFile(path, maxBytes);
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!isRecord(value)) throw new Error("Invalid manifest");
  return value as Record<string, unknown>;
}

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

type LockedPackages = Record<string, Record<string, unknown>>;

type InstalledDeclaration =
  DiscoveredWorkspace["manifest"]["dependencyDeclarations"][number];

async function readLockedPackages(snapshot: string): Promise<LockedPackages> {
  const lock = await readBoundedJsonObject(
    join(snapshot, "package-lock.json"),
    LIMITS.projectEslint.entryBytes,
  );
  if (
    ![2, 3].includes(lock.lockfileVersion as number) ||
    typeof lock.packages !== "object" ||
    lock.packages === null
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_INCONSISTENT");
  return lock.packages as LockedPackages;
}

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

/** The lockfile's entry for a package, from the workspace up to the root. */
function lockedEntry(
  packages: LockedPackages,
  workspaceRoot: string,
  name: string,
): Record<string, unknown> | undefined {
  let context = workspaceRoot;
  for (;;) {
    const entry = packages[posix.join(context, "node_modules", name)];
    if (entry !== undefined || context === ".") return entry;
    context = posix.dirname(context);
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
  root: string,
  packages: LockedPackages,
  { relativeRoot }: DiscoveredWorkspace,
  declaration: InstalledDeclaration,
): Promise<void> {
  const { name, section, specifier } = declaration;
  const lockedManifest = packages[relativeRoot === "." ? "" : relativeRoot];
  const declared = lockedManifest?.[section] as
    Record<string, unknown> | undefined;
  const actual = await installed(root, relativeRoot, name);
  if (
    actual === undefined &&
    !mayBeMissing(lockedEntry(packages, relativeRoot, name), declaration)
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
  if (
    declared?.[name] !== specifier ||
    (actual !== undefined &&
      !matchesLockfile(root, packages[actual.link], actual))
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_INCONSISTENT");
}

async function inspectInstallation(checkoutRoot: string, snapshotRoot: string) {
  const root = await realpath(checkoutRoot),
    snapshot = await realpath(snapshotRoot);
  const packages = await readLockedPackages(snapshot);
  const registry = await captureSnapshotRegistry(snapshot);
  const workspaces = await discoverWorkspaces(registry);
  await assertNoShadowInstallations(
    root,
    registry,
    new Set(workspaces.map((workspace) => workspace.relativeRoot)),
  );
  const engineDeclarationRoots = new Set<string>();
  for (const workspace of workspaces) {
    for (const declaration of workspace.manifest.dependencyDeclarations) {
      await assertDeclarationInstalled(root, packages, workspace, declaration);
      if (declaration.name === "eslint")
        engineDeclarationRoots.add(workspace.relativeRoot);
    }
  }
  return { root, packages, engineDeclarationRoots };
}

export function createProjectEslintInstallationResolver(
  checkoutRoot: string,
  snapshotRoot: string,
): (projectRoot: string) => Promise<ProjectEslintInstallation> {
  // Shared only within this invocation. Recheck the selected engine for
  // each project, even when every other installation input is identical.
  let inspection: ReturnType<typeof inspectInstallation> | undefined;
  return async (projectRoot) => {
    try {
      inspection ??= inspectInstallation(checkoutRoot, snapshotRoot);
      const { root, packages, engineDeclarationRoots } = await inspection;
      const engineDeclared = [...engineDeclarationRoots].some((declaredRoot) =>
        isInFolder(declaredRoot, projectRoot),
      );
      if (!engineDeclared)
        throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
      const engine = await installed(root, projectRoot, "eslint");
      if (engine === undefined)
        throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
      if (engine.manifest.version !== SUPPORTED_PROJECT_ESLINT_VERSION)
        throw new ProjectEslintFailureError(
          "PROJECT_ESLINT_VERSION_UNSUPPORTED",
        );
      if (packages[engine.link]?.version !== engine.manifest.version)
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
