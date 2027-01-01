import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { isMissingPathError } from "../../../shared/path-errors.js";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isContainedPath as contained } from "../../../shared/repository-path.js";
import {
  dependencyPathParts,
  isInstalledDependencyPath,
} from "./dependency-inputs.js";
import { sha256Hex } from "../../../shared/sha256.js";
import {
  canonical,
  hasDependencyEntry,
  isLstatMissing,
} from "./path-presence.js";

export interface DependencyCaptureContext {
  readonly repositoryRoot: string;
  readonly snapshots?: Readonly<{ baselineDir: string; targetDir: string }>;
}

/** Whether only snapshot files may be read, and under which of Knip's rules. */
export type SnapshotOnly = boolean | "knip";

/** The trusted directories of one capture, and how paths are named by them. */
export class DependencyRoots {
  private readonly roots: Readonly<Record<string, string>>;
  private readonly aliases: Readonly<Record<string, string>>;
  /** Alias entries sorted for `identify()`: longest root first, then by
   * specificity. `aliases` never changes after construction, so the order
   * is computed once instead of per `identify()` call. */
  private readonly aliasesByLength: readonly (readonly [string, string])[];
  /** Aliases then canonical roots, longest path first, for `supportedAbsence`. */
  private readonly mappingsByLength: readonly (readonly [string, string])[];
  private readonly allowed: Readonly<Record<string, string | undefined>>;
  /** What `ancestorVerdict` found for each folder. One capture sees a folder one
   * way throughout; validating its manifest looks at every folder afresh. */
  private readonly ancestors = new Map<string, boolean | undefined>();
  /** Identifies the scope a manifest was captured under. */
  readonly identity: string;

  constructor(
    context: DependencyCaptureContext,
    private readonly snapshotOnly: SnapshotOnly,
  ) {
    this.aliases = {
      packages: resolve(context.repositoryRoot, "node_modules"),
      typescript: dirname(fileURLToPath(import.meta.resolve("typescript"))),
      repository: resolve(context.repositoryRoot),
      ...(context.snapshots === undefined
        ? {}
        : {
            baseline: resolve(context.snapshots.baselineDir),
            target: resolve(context.snapshots.targetDir),
          }),
    };
    const priority = (name: string) =>
      snapshotOnly ? (name === "baseline" ? 2 : name === "target" ? 1 : 0) : 0;
    this.aliasesByLength = Object.freeze(
      Object.entries(this.aliases)
        .sort(
          (a, b) =>
            b[1].length - a[1].length || priority(b[0]) - priority(a[0]),
        )
        .map(([name, path]) => Object.freeze([name, path] as const)),
    );
    this.roots = Object.fromEntries(
      Object.entries(this.aliases).map(([name, path]) => [
        name,
        canonical(path) ?? path,
      ]),
    );
    this.mappingsByLength = Object.freeze(
      [...Object.entries(this.aliases), ...Object.entries(this.roots)].sort(
        (a, b) => b[1].length - a[1].length,
      ),
    );
    this.allowed = snapshotOnly
      ? {
          baseline:
            context.snapshots === undefined
              ? undefined
              : canonical(this.roots.baseline!),
          target:
            context.snapshots === undefined
              ? undefined
              : canonical(this.roots.target!),
        }
      : {
          packages: canonical(this.roots.packages!),
          typescript: canonical(this.roots.typescript!),
        };
    this.identity = sha256Hex(
      JSON.stringify(
        snapshotOnly
          ? {
              policy:
                snapshotOnly === "knip"
                  ? "knip-snapshot-manifests-v2"
                  : "knip-snapshot-v1",
              repository: this.roots.repository,
            }
          : {
              policy: "installed-packages-v2",
              repository: this.roots.repository,
              allowed: this.allowed,
            },
      ),
    );
  }

  /** The canonical directory of a named root. */
  directory(name: string): string | undefined {
    return this.roots[name];
  }

  allowedRoot(real: string): readonly [string, string] | undefined {
    const root = Object.entries(this.allowed).find(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && contained(entry[1], real),
    );
    if (root !== undefined) return root;
    const repository = this.roots.repository!;
    // Knip may read installed command metadata, never installed source code.
    // Canonical containment also rejects package links into live source/outside.
    const installedRead = this.snapshotOnly
      ? this.snapshotOnly === "knip" && basename(real) === "package.json"
      : true;
    if (
      installedRead &&
      contained(repository, real) &&
      isInstalledDependencyPath(relativeRepositoryPath(repository, real))
    )
      return ["repository", repository];
    return undefined;
  }

  /** A path's canonical location, when that is repository source. */
  repositoryFolder(path: string): string | undefined {
    const real = canonical(path);
    const repository = this.roots.repository!;
    if (real === undefined || !contained(repository, real)) return undefined;
    const folder = relativeRepositoryPath(repository, real);
    return isInstalledDependencyPath(folder) ? undefined : folder;
  }

  /** Missing leaves are trustworthy only after checking their nearest existing
   * ancestor. A package link into live source, outside, or nowhere is denied. */
  supportedAbsence(absolute: string): boolean {
    let parent = dirname(absolute);
    for (let depth = 0; depth < 128; depth++) {
      const verdict = this.ancestorVerdict(parent);
      if (verdict !== undefined) return verdict;
      const next = dirname(parent);
      if (next === parent) return false;
      parent = next;
    }
    return false;
  }

  /** Resolving a folder reads every folder above it, and compilers ask for
   * thousands of missing files in the same few folders. */
  private ancestorVerdict(parent: string): boolean | undefined {
    if (this.ancestors.has(parent)) return this.ancestors.get(parent);
    const verdict = this.existingAncestorVerdict(parent);
    this.ancestors.set(parent, verdict);
    return verdict;
  }

  /** Decides from `parent` when it exists; undefined means try its parent. */
  private existingAncestorVerdict(parent: string): boolean | undefined {
    try {
      if (!hasDependencyEntry(parent)) return undefined;
      const real = realpathSync(parent);
      const metadata = statSync(real);
      if (!metadata.isDirectory() && !metadata.isFile()) return false;
      return this.isTrustedAncestor(parent, real);
    } catch (error) {
      if (!isMissingPathError(error)) return false;
      return isLstatMissing(parent) ? undefined : false;
    }
  }

  private isTrustedAncestor(parent: string, real: string): boolean {
    const mapping = this.mappingsByLength.find(([, alias]) =>
      contained(alias, parent),
    );
    if (
      mapping !== undefined &&
      real === resolve(this.roots[mapping[0]]!, relative(mapping[1], parent))
    )
      return true;
    if (
      this.mappingsByLength.some(
        ([name, alias]) =>
          contained(parent, alias) &&
          resolve(real, relative(parent, alias)) === this.roots[name],
      )
    )
      return true;
    return this.allowedRoot(real) !== undefined;
  }

  identify(path: string): string {
    const absolute = resolve(path);
    for (const [name, root] of this.aliasesByLength) {
      if (contained(root, absolute))
        return `${name}:${relativeRepositoryPath(root, absolute) || "."}`;
    }
    for (const [name, root] of Object.entries(this.roots)) {
      if (contained(root, absolute))
        return `${name}:${relativeRepositoryPath(root, absolute) || "."}`;
    }
    for (const [name, root] of Object.entries(this.roots)) {
      // Normalize only ancestry shared with the trusted root. Resolving the
      // candidate's parent here would erase a dependency-directory symlink.
      let shared = this.aliases[name]!;
      while (!contained(shared, absolute) && dirname(shared) !== shared)
        shared = dirname(shared);
      const canonicalAbsolute = resolve(
        canonical(shared) ?? shared,
        relative(shared, absolute),
      );
      const candidate = `${name}:${relativeRepositoryPath(root, canonicalAbsolute)}`;
      try {
        dependencyPathParts(candidate);
        return candidate;
      } catch {
        /* try another semantic ancestor */
      }
    }
    throw new TypeError("Unsupported dependency scope");
  }

  /** The inverse of `identify()`: naming the result again gives `identifier`. */
  path(identifier: string): string {
    const [name, path] = dependencyPathParts(identifier);
    // Behind a linked `node_modules`, one root's canonical directory can lie
    // inside another's, so only the alias names the same file again. Ancestor
    // paths are measured from the canonical root.
    const root = (path.startsWith("../") ? this.roots : this.aliases)[name];
    if (root === undefined) throw new TypeError("Unavailable dependency root");
    return resolve(root, ...path.split("/"));
  }
}
