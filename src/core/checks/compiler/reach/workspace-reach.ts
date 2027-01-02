import { posix } from "node:path";
import { isRecord } from "#src/shared/is-record.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "#src/core/project/types.js";
import {
  owningWorkspace,
  workspaceContainsFile,
} from "#src/core/project/workspace-owner.js";
import { packageName } from "#src/core/checks/project/package-name.js";
import { compilerConfigurationInputsForInspection } from "../config/configuration-paths.js";
import { ConfigurationInputReader } from "../config/configuration-input-reader.js";
import type { InstalledPackages } from "./installed-packages.js";
import { pathFrom, type SourceMentions } from "./mentions.js";
import {
  configuredPaths,
  foldersForPackage,
  readProjectOptions,
  type ProjectOptions,
} from "./project-options.js";
import { WorkspaceSources } from "./workspace-sources.js";

/** Stands for files that belong to no workspace. */
const UNOWNED = "";

/** Packages that TypeScript loads although no source file names them. */
const IMPLICIT_PACKAGE = /^(?:@types|@typescript)\//u;

/** A path through `node_modules`, which can lead to a linked workspace. */
const THROUGH_INSTALLATION = /(?:^|\/)node_modules\/(.+)$/u;

/** The start, and everything that leads on from it. */
function followAll(
  start: string,
  next: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const found = new Set([start]);
  // A set also visits what is added to it during the loop.
  for (const item of found)
    for (const following of next.get(item) ?? []) found.add(following);
  return found;
}

/** Follows imports between the workspaces of one snapshot. */
export class WorkspaceReach {
  /** Workspaces by every name an import could use for them. */
  private readonly names = new Map<string, Set<string>>();
  private readonly configurations: ConfigurationInputReader;
  private readonly sources: WorkspaceSources;

  constructor(
    private readonly inspection: RepositoryInspection,
    private readonly installed: InstalledPackages,
    /** Whether the change could affect files that do not import it. */
    private readonly changesGlobals: () => Promise<boolean>,
    private readonly signal: AbortSignal | undefined,
  ) {
    for (const { name, relativeRoot } of inspection.workspaces)
      this.addName(name ?? posix.basename(relativeRoot), relativeRoot);
    for (const [name, folders] of installed.links)
      for (const folder of folders) this.addName(name, this.ownerOf(folder));
    this.nameDependentPackages();
    this.sources = new WorkspaceSources(
      inspection.snapshotRoot,
      (path) => this.ownerOf(path),
      signal,
    );
    this.configurations = new ConfigurationInputReader(
      inspection.snapshotRoot,
      true,
      signal,
    );
  }

  /** The workspace a path belongs to, or a stand-in when it has none. */
  ownerOf(path: string): string {
    return (
      owningWorkspace(this.inspection.workspaces, `${path}/`)?.relativeRoot ??
      UNOWNED
    );
  }

  /** Whether the workspace's project could load a file of these owners. */
  async reaches(
    workspace: WorkspaceInspection,
    owners: ReadonlySet<string>,
  ): Promise<boolean> {
    const options = await this.optionsOf(workspace);
    const reached = this.directlyIncluded(workspace, options);
    const listed = new Set<string>();
    for (const folder of options.included) this.addFolder(listed, folder);
    if ([...listed].some((root) => !reached.has(root))) {
      if (await this.changesGlobals())
        for (const root of listed) reached.add(root);
      else await this.addGlobals(reached, options);
    }
    // A set also visits what is added to it during the loop.
    for (const root of reached) {
      if (owners.has(root)) return true;
      this.addMentions(reached, options, await this.sources.mentionsOf(root));
    }
    return false;
  }

  /**
   * A project that lists other workspaces' files sees the globals in them. The
   * types of those can come from a file that only they import.
   */
  private async addGlobals(
    reached: Set<string>,
    options: ProjectOptions,
  ): Promise<void> {
    for (const { relativeRoot } of this.inspection.workspaces) {
      const { byGlobals } = await this.sources.mentionsOf(relativeRoot);
      this.addMentions(reached, options, byGlobals);
    }
  }

  private addMentions(
    reached: Set<string>,
    options: ProjectOptions,
    { folders, paths, specifiers }: SourceMentions,
  ): void {
    for (const folder of folders) this.addFolder(reached, folder);
    for (const path of paths) this.addPath(reached, path);
    for (const specifier of specifiers)
      this.addSpecifier(reached, options, specifier);
  }

  private addName(name: string, root: string): void {
    const roots = this.names.get(name) ?? new Set<string>();
    roots.add(root);
    this.names.set(name, roots);
  }

  /**
   * An installed package can import a workspace, as a plugin does with the
   * package it extends. Importing the plugin then reaches that workspace.
   */
  private nameDependentPackages(): void {
    const dependents = new Map<string, string[]>();
    for (const [name, dependencies] of this.installed.packages)
      for (const dependency of dependencies)
        dependents.set(dependency, [
          ...(dependents.get(dependency) ?? []),
          name,
        ]);
    for (const [name, roots] of [...this.names])
      for (const dependent of followAll(name, dependents))
        for (const root of roots) this.addName(dependent, root);
  }

  /** What the project loads before any import is followed. */
  private directlyIncluded(
    workspace: WorkspaceInspection,
    options: ProjectOptions,
  ): Set<string> {
    const reached = new Set([workspace.relativeRoot]);
    for (const folder of options.folders) this.addFolder(reached, folder);
    for (const specifier of options.packages)
      this.addSpecifier(reached, options, specifier);
    for (const [name, roots] of this.names)
      if (IMPLICIT_PACKAGE.test(name))
        for (const root of roots) reached.add(root);
    // An installed package's types can import another one that is aliased here.
    for (const name of this.installed.packages.keys())
      for (const folder of foldersForPackage(options, name))
        this.addFolder(reached, folder);
    return reached;
  }

  private addPath(reached: Set<string>, path: string): void {
    const installed = THROUGH_INSTALLATION.exec(path)?.[1];
    if (installed === undefined) reached.add(this.ownerOf(path));
    else this.addPackage(reached, installed);
  }

  private addFolder(reached: Set<string>, folder: string): void {
    this.addPath(reached, folder);
    for (const { relativeRoot } of this.inspection.workspaces)
      if (workspaceContainsFile(folder, relativeRoot))
        reached.add(relativeRoot);
  }

  private addSpecifier(
    reached: Set<string>,
    options: ProjectOptions,
    specifier: string,
  ): void {
    this.addPackage(reached, specifier);
    for (const path of configuredPaths(options, specifier))
      this.addPath(reached, path);
  }

  private addPackage(reached: Set<string>, specifier: string): void {
    const name = packageName(specifier) ?? "";
    for (const root of this.names.get(name) ?? []) {
      reached.add(root);
      // The rest of the specifier can lead to a workspace inside this one.
      const path = pathFrom(root, `.${specifier.slice(name.length)}`);
      if (path !== undefined) reached.add(this.ownerOf(path));
    }
  }

  private async optionsOf(
    workspace: WorkspaceInspection,
  ): Promise<ProjectOptions> {
    const { paths } = await compilerConfigurationInputsForInspection(
      this.inspection,
      workspace,
      this.signal,
    );
    this.configurations.allowWorkspace();
    const configs = new Map<string, Record<string, unknown>>();
    for (const path of paths) {
      const config = await this.configurations.configuration(path);
      if (isRecord(config)) configs.set(path, config);
    }
    if (this.configurations.exhausted)
      throw new Error("Too much configuration to follow");
    return readProjectOptions(workspace, configs);
  }
}
