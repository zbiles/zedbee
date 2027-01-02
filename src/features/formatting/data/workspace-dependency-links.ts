import { pathBelowRoot } from "#src/shared/repository-path.js";
import { isRecord } from "#src/shared/is-record.js";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
} from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { canonicalizeSnapshotRoot } from "#src/core/files/snapshot-root.js";
import { captureSnapshotRegistry } from "#src/core/files/capture-snapshot-registry.js";
import {
  discoverWorkspaces,
  type DiscoveredWorkspace,
} from "#src/core/project/workspaces.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { compareCodeUnits } from "#src/shared/compare.js";
import { isContainedPath } from "#src/shared/repository-path.js";
import { isImportPackageName } from "./project-import-dependencies.js";
import { ProjectWorkspaceLayoutError } from "../contract/workspace-layout-error.js";

export interface DependencyLinkInput {
  /** Canonical live checkout root; used only to locate installed dependency roots. */
  readonly repositoryRoot: string;
  readonly snapshotRoot: string;
  /** One-time setup import: freeze dependency bytes rather than link live packages. */
  readonly captureImportSources?: boolean;
  readonly importConfigPaths?: readonly string[];
  /** Also link installed `@types` packages, which TypeScript loads undeclared. */
  readonly typePackages?: boolean;
}

interface DependencyLink {
  readonly linkPath: string;
  readonly target: string;
}

interface WorkspaceRealRoot {
  readonly relativeRoot: string;
  readonly realRoot: string | undefined;
}

/** Canonical folders: the checkout, the selected snapshot and its mirror. */
interface LinkRoots {
  readonly repository: string;
  readonly snapshot: string;
  readonly tree: string;
}

/** Finds the installed copy of each declared dependency in the live checkout. */
class DependencyLinkPlanner {
  readonly links = new Map<string, string>();

  constructor(
    private readonly input: DependencyLinkInput,
    private readonly roots: LinkRoots,
    private readonly workspaceRealRoots: readonly WorkspaceRealRoot[],
  ) {}

  async addWorkspace(workspace: DiscoveredWorkspace): Promise<void> {
    const names = new Set(
      workspace.manifest.dependencyDeclarations.map(({ name }) => name),
    );
    if (
      this.input.captureImportSources &&
      ![...names].every(isImportPackageName)
    )
      throw new ProjectWorkspaceLayoutError(
        "The project declares an unsupported dependency name; one-time import is unavailable.",
      );
    if (this.input.typePackages === true)
      for (const name of await this.installedTypes(workspace)) names.add(name);
    for (const context of this.lookupDirectories(workspace))
      for (const name of names) {
        const installed = await this.addNearest(context, name);
        if (installed !== undefined && bringsPlugins(name))
          await this.addPackagesBroughtBy(installed, context, names);
      }
  }

  /** The `@types` packages in every `node_modules` a workspace can see. */
  private async installedTypes({
    relativeRoot,
  }: DiscoveredWorkspace): Promise<string[]> {
    const names: string[] = [];
    let folder = relativeRoot;
    for (;;) {
      const types = join(
        this.roots.repository,
        folder,
        "node_modules",
        "@types",
      );
      for (const name of await readdir(types).catch(() => []))
        if (!name.startsWith(".")) names.push(`@types/${name}`);
      if (folder === ".") return names;
      folder = posix.dirname(folder);
    }
  }

  private async addPackagesBroughtBy(
    installed: string,
    context: string,
    declared: ReadonlySet<string>,
  ): Promise<void> {
    // A one-time import copies what each package depends on by itself.
    if (this.input.captureImportSources) return;
    for (const name of await packagesBroughtBy(installed))
      if (!declared.has(name)) await this.addNearest(context, name);
  }

  /** The workspace itself, and the folders of its configurations to import. */
  private lookupDirectories(
    workspace: DiscoveredWorkspace,
  ): ReadonlySet<string> {
    const workspaceRoot = resolve(
      this.roots.repository,
      workspace.relativeRoot,
    );
    const directories = new Set([workspaceRoot]);
    for (const config of this.input.importConfigPaths ?? []) {
      const origin = resolve(this.roots.repository, config);
      if (!isContainedPath(this.roots.repository, origin))
        throw new ProjectWorkspaceLayoutError(
          "The configuration origin is outside the repository.",
        );
      if (isContainedPath(workspaceRoot, origin))
        directories.add(dirname(origin));
    }
    return directories;
  }

  /** Walks up hoisted `node_modules` levels to the first usable installation. */
  private async addNearest(
    context: string,
    name: string,
  ): Promise<string | undefined> {
    let directory = context;
    while (isContainedPath(this.roots.repository, directory)) {
      const candidate = join(directory, "node_modules", name);
      if (await this.addInstalled(candidate, name)) return candidate;
      if (directory === this.roots.repository) return undefined;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
    return undefined;
  }

  private async addInstalled(
    candidate: string,
    name: string,
  ): Promise<boolean> {
    try {
      const metadata = await lstat(candidate);
      const isLink = metadata.isSymbolicLink();
      if (!metadata.isDirectory() && !isLink) return false;
      const real = await realpath(candidate);
      const linkPath = pathBelowRoot(this.roots.repository, candidate);
      if (linkPath === undefined) return false;
      const target =
        isLink && this.isLiveSource(real)
          ? await this.snapshotCopy(real, name)
          : real;
      if (target !== undefined) this.links.set(linkPath, target);
      return true;
    } catch (error) {
      if (error instanceof ProjectWorkspaceLayoutError) throw error;
      return false; // Try the next hoisted level.
    }
  }

  private isLiveSource(real: string): boolean {
    const path = pathBelowRoot(this.roots.repository, real);
    return path !== undefined && !path.split("/").includes("node_modules");
  }

  /**
   * A repository folder linked into node_modules must use the snapshot copy,
   * never live source or untracked build output. Without a copy, only a package
   * that formatting is likely to need stops the check; the rest stay out, and a
   * configuration that does load one fails on its own.
   */
  private async snapshotCopy(
    real: string,
    name: string,
  ): Promise<string | undefined> {
    const workspace = this.workspaceRealRoots.find(
      (entry) => entry.realRoot === real,
    );
    const path =
      workspace?.relativeRoot ?? pathBelowRoot(this.roots.repository, real)!;
    const inSnapshot = await lstat(join(this.roots.snapshot, path)).catch(
      () => undefined,
    );
    if (inSnapshot?.isDirectory() === true)
      return join(this.roots.tree, ...path.split("/"));
    if (this.input.captureImportSources !== true && !isForPrettier(name))
      return undefined;
    throw new ProjectWorkspaceLayoutError(
      `The ${name} installation resolves to live repository code outside the selected snapshot; this layout is unsupported.`,
    );
  }
}

const isForPrettier = (name: string): boolean => name.includes("prettier");

/** Whether configurations load packages that came with this one. */
const bringsPlugins = (name: string): boolean =>
  isForPrettier(name) || name.includes("eslint");

/**
 * The packages a formatter, linter or shared configuration brings along.
 * Prettier looks for plugins it names from the project, where package managers
 * hoist them. ESLint configurations import `@eslint/js` the same way.
 */
async function packagesBroughtBy(packageRoot: string): Promise<string[]> {
  const manifest: unknown = await readFile(
    join(packageRoot, "package.json"),
    "utf8",
  )
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => undefined);
  if (!isRecord(manifest)) return [];
  return [manifest.dependencies, manifest.peerDependencies].flatMap((names) =>
    isRecord(names) ? Object.keys(names) : [],
  );
}

/**
 * Plans the installed dependency links for the mirror. Only dependency roots
 * that the selected snapshot's own manifests declare are linked — never a
 * whole live `node_modules` tree. A link that resolves into a tracked
 * repository folder is remapped to its snapshot copy; live repository code is
 * never linked.
 */
export async function planDependencyLinks(
  input: DependencyLinkInput,
  treeRoot: string,
): Promise<readonly DependencyLink[]> {
  const repositoryRoot = await canonicalizeSnapshotRoot(input.repositoryRoot);
  const snapshotRoot = await canonicalizeSnapshotRoot(input.snapshotRoot);
  const registry = await captureSnapshotRegistry(snapshotRoot);
  const workspaces = await discoverWorkspaces(registry);
  const workspaceRealRoots = await Promise.all(
    workspaces.map(async ({ relativeRoot }) => ({
      relativeRoot,
      realRoot: await realpath(resolve(repositoryRoot, relativeRoot)).catch(
        () => undefined,
      ),
    })),
  );
  const planner = new DependencyLinkPlanner(
    input,
    { repository: repositoryRoot, snapshot: snapshotRoot, tree: treeRoot },
    workspaceRealRoots,
  );
  for (const workspace of workspaces) await planner.addWorkspace(workspace);
  if (planner.links.size > LIMITS.mirror.dependencyLinks) {
    throw new ProjectWorkspaceLayoutError(
      "The project declares more dependencies than the formatting workspace supports.",
    );
  }
  return [...planner.links.entries()]
    .map(([linkPath, target]) => ({ linkPath, target }))
    .sort((left, right) => compareCodeUnits(left.linkPath, right.linkPath));
}

export async function attachDependencyLink(
  treeRoot: string,
  { linkPath, target }: DependencyLink,
): Promise<void> {
  const destination = join(treeRoot, ...linkPath.split("/"));
  await mkdir(dirname(destination), { recursive: true });
  await symlink(
    target,
    destination,
    process.platform === "win32" ? "junction" : "dir",
  ).catch(() => undefined);
}
