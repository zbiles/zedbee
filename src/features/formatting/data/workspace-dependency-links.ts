import { pathBelowRoot } from "../../../shared/repository-path.js";
import { lstat, mkdir, realpath, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import { discoverWorkspaces } from "../../../core/project/workspaces.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { isImportPackageName } from "./project-import-dependencies.js";
import { ProjectWorkspaceLayoutError } from "../contract/workspace-layout-error.js";

export interface DependencyLinkInput {
  /** Canonical live checkout root; used only to locate installed dependency roots. */
  readonly repositoryRoot: string;
  readonly snapshotRoot: string;
  /** One-time setup import: freeze dependency bytes rather than link live packages. */
  readonly captureImportSources?: boolean;
  readonly importConfigPaths?: readonly string[];
}

interface DependencyLink {
  readonly linkPath: string;
  readonly target: string;
}

type DeclaringWorkspace = Awaited<
  ReturnType<typeof discoverWorkspaces>
>[number];

interface WorkspaceRealRoot {
  readonly relativeRoot: string;
  readonly realRoot: string | undefined;
}

/** Finds the installed copy of each declared dependency in the live checkout. */
class DependencyLinkPlanner {
  readonly links = new Map<string, string>();

  constructor(
    private readonly input: DependencyLinkInput,
    private readonly repositoryRoot: string,
    private readonly treeRoot: string,
    private readonly workspaceRealRoots: readonly WorkspaceRealRoot[],
  ) {}

  async addWorkspace(workspace: DeclaringWorkspace): Promise<void> {
    const names = new Set(
      workspace.manifest.dependencyDeclarations.map(({ name }) => name),
    );
    for (const context of this.lookupDirectories(workspace)) {
      for (const name of names) {
        if (this.input.captureImportSources && !isImportPackageName(name))
          throw new ProjectWorkspaceLayoutError(
            "The project declares an unsupported dependency name; one-time import is unavailable.",
          );
        await this.addNearest(context, name);
      }
    }
  }

  /** The workspace itself, and the folders of its configurations to import. */
  private lookupDirectories(
    workspace: DeclaringWorkspace,
  ): ReadonlySet<string> {
    const workspaceRoot = resolve(this.repositoryRoot, workspace.relativeRoot);
    const directories = new Set([workspaceRoot]);
    for (const config of this.input.importConfigPaths ?? []) {
      const origin = resolve(this.repositoryRoot, config);
      if (!isContainedPath(this.repositoryRoot, origin))
        throw new ProjectWorkspaceLayoutError(
          "The configuration origin is outside the repository.",
        );
      if (isContainedPath(workspaceRoot, origin))
        directories.add(dirname(origin));
    }
    return directories;
  }

  /** Walks up hoisted `node_modules` levels to the first usable installation. */
  private async addNearest(context: string, name: string): Promise<void> {
    let directory = context;
    while (isContainedPath(this.repositoryRoot, directory)) {
      if (await this.addInstalled(join(directory, "node_modules", name), name))
        return;
      if (directory === this.repositoryRoot) return;
      const parent = dirname(directory);
      if (parent === directory) return;
      directory = parent;
    }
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
      const linkPath = pathBelowRoot(this.repositoryRoot, candidate);
      if (linkPath === undefined) return false;
      this.links.set(
        linkPath,
        isLink && this.isLiveSource(real)
          ? this.snapshotCopy(real, name)
          : real,
      );
      return true;
    } catch (error) {
      if (error instanceof ProjectWorkspaceLayoutError) throw error;
      return false; // Try the next hoisted level.
    }
  }

  private isLiveSource(real: string): boolean {
    const path = pathBelowRoot(this.repositoryRoot, real);
    return path !== undefined && !path.split("/").includes("node_modules");
  }

  /**
   * A workspace package linked into node_modules must use the snapshot copy,
   * never live source or untracked build output.
   */
  private snapshotCopy(real: string, name: string): string {
    const owner = this.workspaceRealRoots.find(
      (entry) => entry.realRoot === real,
    );
    if (owner === undefined) {
      throw new ProjectWorkspaceLayoutError(
        `The ${name} installation resolves to live repository code outside the selected snapshot; this layout is unsupported.`,
      );
    }
    return join(this.treeRoot, ...owner.relativeRoot.split("/"));
  }
}

/**
 * Plans the installed dependency links for the mirror. Only dependency roots
 * that the selected snapshot's own manifests declare are linked — never a
 * whole live `node_modules` tree. A link that resolves into a tracked
 * workspace package is remapped to that package's snapshot copy; anything
 * else that would reintroduce live repository code fails as an unsupported
 * layout.
 */
export async function planDependencyLinks(
  input: DependencyLinkInput,
  treeRoot: string,
): Promise<readonly DependencyLink[]> {
  const repositoryRoot = await canonicalizeSnapshotRoot(input.repositoryRoot);
  const registry = await captureSnapshotRegistry(
    await canonicalizeSnapshotRoot(input.snapshotRoot),
  );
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
    repositoryRoot,
    treeRoot,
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
