import { LIMITS } from "../../../settings/limits.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../catalog/supported-eslint-version.js";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import semver from "semver";
import { isContainedPath } from "../../../shared/repository-path.js";
import { openWithoutFollowing } from "../../../project/open-contained-file.js";
import { readBoundedBytes } from "../../../project/read-contained-bytes.js";
import { captureSnapshotRegistry } from "../../../project/capture-snapshot-registry.js";
import { type SnapshotRegistry } from "../../../project/snapshot-registry.js";
import { discoverWorkspaces } from "../../../project/workspaces.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintInstallation,
} from "./types.js";

export async function readBoundedJsonObject(
  path: string,
  maxBytes = LIMITS.files.manifestBytes,
): Promise<Record<string, unknown>> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.size > maxBytes)
    throw new Error("Invalid manifest");
  const handle = await openWithoutFollowing(path);
  let bytes: Buffer;
  try {
    bytes = await readBoundedBytes(handle, path, maxBytes);
  } finally {
    await handle.close();
  }
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid manifest");
  return value as Record<string, unknown>;
}

/** Resolve only node_modules entries rooted inside this checkout; never Node's ancestor fallback. */
async function installed(
  root: string,
  projectRoot: string,
  name: string,
): Promise<{
  manifest: Record<string, unknown>;
  packageRoot: string;
  link: string;
}> {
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
        link: relative(root, candidate).split(sep).join("/"),
      };
    if (context === root) break;
    context = dirname(context);
  }
  throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
}
type LockedPackages = Record<string, Record<string, unknown>>;
type InstalledWorkspace = Awaited<
  ReturnType<typeof discoverWorkspaces>
>[number];
type InstalledDeclaration =
  InstalledWorkspace["manifest"]["dependencyDeclarations"][number];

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

async function assertDeclarationInstalled(
  root: string,
  packages: LockedPackages,
  workspace: InstalledWorkspace,
  declaration: InstalledDeclaration,
): Promise<void> {
  const lockedManifest =
    packages[workspace.relativeRoot === "." ? "" : workspace.relativeRoot];
  const actual = await installed(
    root,
    workspace.relativeRoot,
    declaration.name,
  );
  const raw = packages[actual.link];
  const locked =
    raw?.link === true && typeof raw.resolved === "string"
      ? packages[raw.resolved]
      : raw;
  const declarations = lockedManifest?.[declaration.section] as
    Record<string, unknown> | undefined;
  const range = semver.validRange(declaration.specifier);
  const version = actual.manifest.version;
  const workspaceRange =
    declaration.specifier.startsWith("workspace:") && raw?.link === true;
  if (
    typeof version !== "string" ||
    locked?.version !== version ||
    declarations?.[declaration.name] !== declaration.specifier ||
    (range === null ? !workspaceRange : !semver.satisfies(version, range))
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
      const engineDeclared = [...engineDeclarationRoots].some(
        (declaredRoot) =>
          declaredRoot === "." ||
          declaredRoot === projectRoot ||
          projectRoot.startsWith(`${declaredRoot}/`),
      );
      if (!engineDeclared)
        throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_MISSING");
      const engine = await installed(root, projectRoot, "eslint");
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
