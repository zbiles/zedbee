import { posix } from "node:path";
import { joinSnapshotReaders } from "../../git/snapshot/work.js";
import { readContainedFile } from "../../project/read-json.js";
import {
  type SnapshotRegistry,
  captureSnapshotRegistry,
} from "../../project/snapshot-registry.js";
import type {
  WorkspaceInspection,
  RepositoryInspection,
} from "../../project/types.js";
import { LIMITS } from "../../settings/limits.js";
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

function enqueueSpecifierScope(
  sourcePath: string,
  specifier: string,
  aliases: SnapshotAliases,
  mappings: Record<string, readonly string[]>,
  scopes: readonly WorkspaceInspection[],
  scopeFor: (path: string) => WorkspaceInspection | undefined,
  enqueue: (scope: WorkspaceInspection | undefined) => void,
): void {
  const target = aliases.resolve(sourcePath, specifier);
  if (target !== undefined) {
    mappings[normalizedAliasSpecifier(specifier)] = [target];
    enqueue(scopeFor(target));
  } else if (specifier.startsWith(".")) {
    const candidate = posix.normalize(
      posix.join(posix.dirname(sourcePath), specifier),
    );
    const scope = scopeFor(candidate);
    if (scope === undefined) return;
    const index = scopeModuleIndex(scope);
    if (
      index.stems.has(candidate.replace(SOURCE_EXTENSION, "")) ||
      index.directories.has(candidate)
    )
      enqueue(scope);
  } else {
    enqueue(
      scopes.find(
        (scope) =>
          scope.name !== undefined &&
          (specifier === scope.name || specifier.startsWith(`${scope.name}/`)),
      ),
    );
  }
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

/** Prepare the selected workspace and only statically reachable sibling scopes. */

export async function prepareSnapshotAliases(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  selected: WorkspaceInspection,
  collectCommentImports?: CommentImports,
  options?: {
    readonly registry?: SnapshotRegistry;
    readonly onSpecifier?: (sourcePath: string, specifier: string) => void;
  },
): Promise<PreparedSnapshotAliases> {
  const registry =
    options?.registry ?? (await captureSnapshotRegistry(snapshotRoot));
  const workspaces = new Map<string, SnapshotAliases>();
  const paths = new Map<string, Readonly<Record<string, readonly string[]>>>();
  const sourceFiles = new Set<string>();
  const pending = [selected];
  const queued = new Set([selected.relativeRoot]);
  const scopes = [...inspection.workspaces].sort(
    (a, b) =>
      Number(a.relativeRoot === ".") - Number(b.relativeRoot === ".") ||
      b.relativeRoot.length - a.relativeRoot.length,
  );
  const scopeFor = (path: string) =>
    scopes.find(
      (scope) =>
        scope.relativeRoot === "." || path.startsWith(`${scope.relativeRoot}/`),
    );
  const enqueue = (scope: WorkspaceInspection | undefined) => {
    if (scope === undefined || queued.has(scope.relativeRoot)) return;
    queued.add(scope.relativeRoot);
    pending.push(scope);
  };
  for (const workspace of pending) {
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
        collectCommentImports,
      )) {
        options?.onSpecifier?.(sourcePath, specifier);
        enqueueSpecifierScope(
          sourcePath,
          specifier,
          aliases,
          mappings,
          scopes,
          scopeFor,
          enqueue,
        );
      }
    }
    paths.set(workspace.relativeRoot, mappings);
  }
  return { workspaces, paths, sourceFiles: [...sourceFiles] };
}
