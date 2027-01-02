import { join, posix } from "node:path";
import type { SnapshotRegistry } from "#src/core/files/snapshot-registry.js";
import { ProjectEslintFailureError } from "#src/features/lint/contract/project/types.js";
import { isInFolder } from "#src/shared/repository-path.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { readBoundedJsonObject } from "./manifest.js";

const LOCKFILE = "package-lock.json";

/** One package-lock.json: where npm ran, and what it installed from there. */
export class Lockfile {
  constructor(
    readonly folder: string,
    /** By path from the lockfile's own folder. */
    readonly packages: Readonly<Record<string, Record<string, unknown>>>,
  ) {}

  /** The entry for a repository path, such as a workspace or a package. */
  entry(path: string): Record<string, unknown> | undefined {
    return this.packages[posix.relative(this.folder, path)];
  }

  /** The entry for a package, from a workspace up to the lockfile's folder. */
  packageFor(
    workspaceRoot: string,
    name: string,
  ): Record<string, unknown> | undefined {
    let context = workspaceRoot;
    for (;;) {
      const entry = this.entry(posix.join(context, "node_modules", name));
      if (entry !== undefined || context === this.folder) return entry;
      context = posix.dirname(context);
    }
  }
}

/** The npm lockfiles of one snapshot, each read only when a project needs it. */
export class Lockfiles {
  private readonly folders: readonly string[];
  private readonly reads = new Map<string, Promise<Lockfile>>();

  constructor(
    private readonly snapshot: string,
    registry: SnapshotRegistry,
  ) {
    this.folders = registry
      .entries()
      .filter(
        ({ repositoryPath, targetKind }) =>
          targetKind === "file" && posix.basename(repositoryPath) === LOCKFILE,
      )
      .map(({ repositoryPath }) => posix.dirname(repositoryPath))
      .sort((left, right) => left.length - right.length);
  }

  /**
   * The lockfile npm used for a folder. An outer one that lists the folder
   * wins, since npm ignores a lockfile left behind inside a workspace.
   */
  async governing(folder: string): Promise<Lockfile> {
    let nearest: Lockfile | undefined;
    for (const candidate of this.folders) {
      if (!isInFolder(candidate, folder)) continue;
      nearest = await this.read(candidate);
      if (nearest.entry(folder) !== undefined) return nearest;
    }
    if (nearest !== undefined) return nearest;
    throw new ProjectEslintFailureError("PROJECT_ESLINT_INSTALL_INCONSISTENT");
  }

  private read(folder: string): Promise<Lockfile> {
    let pending = this.reads.get(folder);
    if (pending === undefined) {
      pending = this.load(folder);
      this.reads.set(folder, pending);
    }
    return pending;
  }

  private async load(folder: string): Promise<Lockfile> {
    const { lockfileVersion, packages } = await readBoundedJsonObject(
      join(this.snapshot, folder, LOCKFILE),
      LIMITS.projectEslint.entryBytes,
    );
    if (
      ![2, 3].includes(lockfileVersion as number) ||
      typeof packages !== "object" ||
      packages === null
    )
      throw new ProjectEslintFailureError(
        "PROJECT_ESLINT_INSTALL_INCONSISTENT",
      );
    return new Lockfile(folder, packages as Lockfile["packages"]);
  }
}
