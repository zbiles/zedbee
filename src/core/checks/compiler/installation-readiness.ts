import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { dirname, join, resolve } from "node:path";
import type * as ts from "typescript";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { CapturedDependencies } from "../cache/captured-dependencies.js";
import type {
  DependencyInputManifest,
  DependencyProbe,
} from "../contract/dependency-manifest.js";
import { packageName } from "../project/package-name.js";

/** The programs of one workspace and where their packages may be installed. */
export interface InstallationScope {
  readonly programs: readonly ts.Program[];
  readonly repositoryRoot: string;
  readonly inspection: RepositoryInspection;
  readonly workspace: WorkspaceInspection;
  readonly dependencies: CapturedDependencies;
}

function isPlainPackageName(name: string): boolean {
  return (
    name.length <= 214 &&
    packageName(name) === name &&
    !name.split("/").some((part) => part === "." || part === "..")
  );
}

/**
 * Finds each declared package's installed manifest, nearest folder first.
 * Declarations the programs never imported, such as lint plugins, are looked up
 * in a separate view: they are not analysis inputs, so they must neither spend
 * mandatory capture capacity nor add failures to it.
 */
class InstalledManifests {
  readonly witnesses: DependencyProbe[] = [];
  /** False once a package was found outside the root installation. */
  rootOnly = true;
  private readonly unimported: CapturedDependencies;
  private readonly root: string;
  private readonly files: ReadonlyMap<string, DependencyProbe>;

  constructor(
    private readonly repositoryRoot: string,
    manifest: DependencyInputManifest,
  ) {
    this.root = resolve(repositoryRoot);
    this.unimported = new CapturedDependencies({ repositoryRoot });
    this.files = new Map(
      manifest.probes
        .filter((probe) => probe.kind === "file")
        .map((probe) => [probe.path, probe]),
    );
  }

  find(name: string, workspaceRoot: string): boolean {
    let directory = resolve(this.repositoryRoot, workspaceRoot);
    for (let depth = 0; depth < 64; depth++) {
      if (!isContainedPath(this.root, directory)) return false;
      if (this.isInstalledIn(directory, name)) {
        this.rootOnly &&= directory === this.root;
        return true;
      }
      if (directory === this.root) return false;
      directory = dirname(directory);
    }
    return false;
  }

  hasFailed(): boolean {
    return this.unimported.failure() !== undefined;
  }

  private isInstalledIn(directory: string, name: string): boolean {
    const manifestPath = join(directory, "node_modules", name, "package.json");
    const path = relativeRepositoryPath(this.root, manifestPath);
    const witness =
      this.files.get(`repository:${path}`) ??
      (directory === this.root
        ? this.files.get(`packages:${name}/package.json`)
        : undefined);
    if (witness === undefined) return this.unimported.fileExists(manifestPath);
    this.witnesses.push(witness);
    return true;
  }
}

function importsOnlyOwnSources({
  inspection,
  programs,
  workspace,
}: InstallationScope): boolean {
  const workspaceRoot = resolve(
    inspection.snapshotRoot,
    workspace.relativeRoot,
  );
  return programs.every((program) =>
    program
      .getSourceFiles()
      .every(
        (file) =>
          program.isSourceFileFromExternalLibrary(file) ||
          program.isSourceFileDefaultLibrary(file) ||
          isContainedPath(workspaceRoot, resolve(file.fileName)),
      ),
  );
}

/** Proves that every declared package is installed, so no diagnostic can name
 * an absent one and the installation-only semantic pass can be skipped. Missing
 * and unsupported installations retain the original diagnostic path. */
export function installationReady(
  declared: ReadonlySet<string>,
  scope: InstallationScope,
): boolean {
  const { dependencies, repositoryRoot, workspace } = scope;
  if (declared.size === 0) return true;
  if (
    declared.size > 500 ||
    resolve(repositoryRoot) !== resolve(dependencies.context.repositoryRoot)
  )
    return false;
  try {
    const manifest = dependencies.manifest();
    if (manifest === undefined) return false;
    const installed = new InstalledManifests(repositoryRoot, manifest);
    const workspaceRoot =
      workspace.canonicalRelativeRoot ?? workspace.relativeRoot;
    for (const name of declared)
      if (!isPlainPackageName(name) || !installed.find(name, workspaceRoot))
        return false;
    if (installed.hasFailed()) return false;
    // A workspace-local installation says nothing about a sibling source imported
    // into its program. Keep the existing diagnostic path for those programs.
    if (!installed.rootOnly && !importsOnlyOwnSources(scope)) return false;
    return dependencies.validate({
      version: 1,
      roots: manifest.roots,
      probes: installed.witnesses.sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      ),
    });
  } catch {
    return false;
  }
}
