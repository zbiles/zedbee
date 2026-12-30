import { posix } from "node:path";
import { joinSnapshotReaders } from "../../core/git/snapshot/work.js";
import { readContainedFile } from "../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../core/project/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import type {
  WorkspaceInspection,
  RepositoryInspection,
} from "../../core/project/types.js";
import { LIMITS } from "../../shared/settings/limits.js";
import {
  type SnapshotAliases,
  normalizedAliasSpecifier,
  loadSnapshotAliases,
} from "./aliases.js";
import {
  type CommentImports,
  sourceModuleSpecifiers,
} from "./module-specifiers.js";

const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/iu;

interface ScopeModuleIndex {
  readonly stems: ReadonlySet<string>;
  readonly directories: ReadonlySet<string>;
}

const scopeModuleIndexes = new WeakMap<WorkspaceInspection, ScopeModuleIndex>();

/** Source paths without their extension, plus every directory prefix. */
function scopeModuleIndex(scope: WorkspaceInspection): ScopeModuleIndex {
  let index = scopeModuleIndexes.get(scope);
  if (index === undefined) {
    const stems = new Set<string>();
    const directories = new Set<string>();
    for (const path of scope.sourceFiles) {
      stems.add(path.replace(SOURCE_EXTENSION, ""));
      for (
        let slash = path.indexOf("/");
        slash !== -1;
        slash = path.indexOf("/", slash + 1)
      )
        directories.add(path.slice(0, slash));
    }
    index = { stems, directories };
    scopeModuleIndexes.set(scope, index);
  }
  return index;
}

export interface PreparedSnapshotAliases {
  readonly workspaces: ReadonlyMap<string, SnapshotAliases>;
  readonly paths: ReadonlyMap<
    string,
    Readonly<Record<string, readonly string[]>>
  >;
  readonly sourceFiles: readonly string[];
}

/** Reads sources ahead in bounded batches, yielding them in input order. */
async function* readSourcesInOrder(
  registry: SnapshotRegistry,
  sourcePaths: readonly string[],
): AsyncGenerator<readonly [string, string]> {
  for (
    let start = 0;
    start < sourcePaths.length;
    start += LIMITS.concurrency.fileReads
  ) {
    const batch = sourcePaths.slice(
      start,
      start + LIMITS.concurrency.fileReads,
    );
    const sources = await joinSnapshotReaders(
      batch.map((sourcePath) => readContainedFile(registry, sourcePath)),
    );
    for (const [index, sourcePath] of batch.entries())
      yield [sourcePath, sources[index]!] as const;
  }
}

/** The workspaces whose aliases are needed, growing as imports reach them. */
class ReachableScopes {
  readonly pending: WorkspaceInspection[];
  private readonly queued: Set<string>;
  /** Most specific workspace first, the repository root last. */
  private readonly scopes: readonly WorkspaceInspection[];

  constructor(inspection: RepositoryInspection, selected: WorkspaceInspection) {
    this.pending = [selected];
    this.queued = new Set([selected.relativeRoot]);
    this.scopes = [...inspection.workspaces].sort(
      (a, b) =>
        Number(a.relativeRoot === ".") - Number(b.relativeRoot === ".") ||
        b.relativeRoot.length - a.relativeRoot.length,
    );
  }

  /** Queues the workspace that owns a path. */
  enqueueOwner(path: string): void {
    this.enqueue(this.scopeFor(path));
  }

  /** Queues the workspace a specifier without an alias leads to. */
  enqueueSpecifier(sourcePath: string, specifier: string): void {
    if (!specifier.startsWith(".")) {
      this.enqueue(
        this.scopes.find(
          (scope) =>
            scope.name !== undefined &&
            (specifier === scope.name ||
              specifier.startsWith(`${scope.name}/`)),
        ),
      );
      return;
    }
    const candidate = posix.normalize(
      posix.join(posix.dirname(sourcePath), specifier),
    );
    const scope = this.scopeFor(candidate);
    if (scope === undefined) return;
    const index = scopeModuleIndex(scope);
    if (
      index.stems.has(candidate.replace(SOURCE_EXTENSION, "")) ||
      index.directories.has(candidate)
    )
      this.enqueue(scope);
  }

  private scopeFor(path: string): WorkspaceInspection | undefined {
    return this.scopes.find(
      (scope) =>
        scope.relativeRoot === "." || path.startsWith(`${scope.relativeRoot}/`),
    );
  }

  private enqueue(scope: WorkspaceInspection | undefined): void {
    if (scope === undefined || this.queued.has(scope.relativeRoot)) return;
    this.queued.add(scope.relativeRoot);
    this.pending.push(scope);
  }
}

/** Prepare the selected workspace and only statically reachable sibling scopes. */
export async function prepareSnapshotAliases(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  selected: WorkspaceInspection,
  options?: {
    readonly collectCommentImports?: CommentImports;
    readonly registry?: SnapshotRegistry;
    readonly onSpecifier?: (sourcePath: string, specifier: string) => void;
  },
): Promise<PreparedSnapshotAliases> {
  const registry =
    options?.registry ?? (await captureSnapshotRegistry(snapshotRoot));
  const workspaces = new Map<string, SnapshotAliases>();
  const paths = new Map<string, Readonly<Record<string, readonly string[]>>>();
  const sourceFiles = new Set<string>();
  const scopes = new ReachableScopes(inspection, selected);
  for (const workspace of scopes.pending) {
    const aliases = await loadSnapshotAliases(
      snapshotRoot,
      workspace,
      registry,
    );
    workspaces.set(workspace.relativeRoot, aliases);
    const mappings: Record<string, readonly string[]> = Object.create(null);
    for await (const [sourcePath, source] of readSourcesInOrder(
      registry,
      workspace.sourceFiles,
    )) {
      sourceFiles.add(sourcePath);
      for (const specifier of sourceModuleSpecifiers(
        sourcePath,
        source,
        options?.collectCommentImports,
      )) {
        options?.onSpecifier?.(sourcePath, specifier);
        const target = aliases.resolve(sourcePath, specifier);
        if (target === undefined) {
          scopes.enqueueSpecifier(sourcePath, specifier);
        } else {
          mappings[normalizedAliasSpecifier(specifier)] = [target];
          scopes.enqueueOwner(target);
        }
      }
    }
    paths.set(workspace.relativeRoot, mappings);
  }
  return { workspaces, paths, sourceFiles: [...sourceFiles] };
}
