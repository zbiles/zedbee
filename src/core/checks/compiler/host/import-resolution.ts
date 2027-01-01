import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as ts from "typescript";
import { isContainedPath } from "../../../../shared/repository-path.js";
import {
  compilerNodeIdentity,
  isSnapshotPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { installedPath } from "./installed-paths.js";

type ImportResolvers = Required<
  Pick<
    ts.CompilerHost,
    "resolveModuleNameLiterals" | "resolveTypeReferenceDirectiveReferences"
  >
>;

interface ResolverInput {
  readonly state: SnapshotProgramState;
  /** Where the program resolves relative paths from. */
  readonly lookupDirectory: string;
  /** The program's own host. TypeScript makes it find the build output of
   * referenced projects while it creates the program. */
  readonly host: ts.ModuleResolutionHost;
  /** Whether the project names its `typeRoots` itself. */
  readonly setsTypeRoots: boolean;
}

/** A cache must not outlive its program, or be shared with other options. */
function createResolutionCaches(
  directory: string,
): (options: ts.CompilerOptions) => ts.ModuleResolutionCache {
  const caches = new WeakMap<ts.CompilerOptions, ts.ModuleResolutionCache>();
  return (options) => {
    let cache = caches.get(options);
    if (cache === undefined) {
      cache = ts.createModuleResolutionCache(
        directory,
        (name) => name,
        options,
      );
      caches.set(options, cache);
    }
    return cache;
  };
}

/** One name for a file in `node_modules`, however it was reached. Two would make
 * TypeScript treat its classes as different ones. */
function withRealPath<T extends { resolvedFileName?: string | undefined }>(
  state: SnapshotProgramState,
  resolved: T,
): T {
  const { resolvedFileName } = resolved;
  const real =
    resolvedFileName && installedPath(state, resolve(resolvedFileName));
  return real ? { ...resolved, resolvedFileName: real } : resolved;
}

/**
 * Leaves the check incomplete when only the working copy of a linked package has
 * what an unresolved import needs, such as build output that is not in Git. The
 * code may be right, but the package cannot be read from there.
 */
function refuseUnstagedFile(
  state: SnapshotProgramState,
  host: ts.ModuleResolutionHost,
  isFoundBy: (host: ts.ModuleResolutionHost) => boolean,
): void {
  const { dependencies, linkedFolders, repositoryRoot, snapshotRoot } = state;
  let unstaged: string | undefined;
  const found = isFoundBy({
    ...host,
    fileExists: (path) => {
      if (host.fileExists(path)) return true;
      const written = linkedFolders.realPath(resolve(path));
      const real = installedPath(state, written);
      if (real === undefined || !isSnapshotPath(state, real)) return false;
      const live = resolve(repositoryRoot, relative(snapshotRoot, real));
      if (statSync(live, { throwIfNoEntry: false })?.isFile() !== true)
        return false;
      unstaged = resolve(repositoryRoot, relative(snapshotRoot, written));
      return true;
    },
    // TypeScript looks for files only in folders that exist.
    directoryExists: () => true,
  });
  if (found && unstaged !== undefined) dependencies.refuse(unstaged);
}

function rememberEdge(
  { snapshotRoot, edges, linkedFolders }: SnapshotProgramState,
  containingFile: string,
  resolvedFileName: string,
): void {
  const [from, to] = [containingFile, resolvedFileName].map((path) =>
    compilerNodeIdentity(snapshotRoot, linkedFolders.realPath(resolve(path))),
  ) as [string, string];
  const targets = edges.get(from) ?? new Set<string>();
  targets.add(to);
  edges.set(from, targets);
}

function createImportResolver({
  state,
  lookupDirectory,
  host,
}: ResolverInput): ImportResolvers["resolveModuleNameLiterals"] {
  const cacheFor = createResolutionCaches(lookupDirectory);
  return (literals, containingFile, redirectedReference, options, source) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(source, literal, options);
      const resolveWith = (
        from: ts.ModuleResolutionHost,
        withCache?: ts.ModuleResolutionCache,
      ) =>
        ts.resolveModuleName(
          literal.text,
          containingFile,
          options,
          from,
          withCache,
          redirectedReference,
          mode,
        );
      const resolved = resolveWith(host, cacheFor(options));
      if (resolved.resolvedModule === undefined) {
        refuseUnstagedFile(
          state,
          host,
          (live) => resolveWith(live).resolvedModule !== undefined,
        );
        return { resolvedModule: undefined };
      }
      const resolvedModule = withRealPath(state, resolved.resolvedModule);
      rememberEdge(state, containingFile, resolvedModule.resolvedFileName);
      return { ...resolved, resolvedModule };
    });
}

/** Resolves the `types` list and `/// <reference types>` comments. */
function createTypeReferenceResolver({
  state,
  host,
  setsTypeRoots,
}: ResolverInput): ImportResolvers["resolveTypeReferenceDirectiveReferences"] {
  return (
    references,
    containingFile,
    redirectedReference,
    programOptions,
    source,
  ) => {
    const options = { ...programOptions };
    // TypeScript looks for the `types` list among installed packages only
    // when the project has no `typeRoots`. Ours stand in for the default.
    if (!setsTypeRoots) delete options.typeRoots;
    return references.map((reference) => {
      const [name, mode] =
        typeof reference === "string"
          ? [reference, undefined]
          : [
              reference.fileName,
              reference.resolutionMode ?? source?.impliedNodeFormat,
            ];
      const resolveWith = (from: ts.ModuleResolutionHost) =>
        ts.resolveTypeReferenceDirective(
          name,
          containingFile,
          options,
          from,
          redirectedReference,
          undefined,
          mode,
        );
      const resolved = resolveWith(host);
      const directive = resolved.resolvedTypeReferenceDirective;
      if (directive !== undefined)
        return {
          ...resolved,
          resolvedTypeReferenceDirective: withRealPath(state, directive),
        };
      refuseUnstagedFile(
        state,
        host,
        (live) =>
          resolveWith(live).resolvedTypeReferenceDirective !== undefined,
      );
      return resolved;
    });
  };
}

/** Keeps lookups inside the project: an import such as `../../../x`, and the
 * search for a `package.json`, can lead above it. */
function createLookupHost(
  state: SnapshotProgramState,
  host: ts.CompilerHost,
): ts.ModuleResolutionHost {
  const roots = [
    state.snapshotRoot,
    state.repositoryRoot,
    state.typescriptLibraryRoot,
  ];
  // Asks the host each time, because TypeScript replaces its functions.
  return {
    fileExists: (path) =>
      roots.some((root) => isContainedPath(root, resolve(path))) &&
      host.fileExists(path),
    readFile: (path) => host.readFile(path),
    directoryExists: (path) => host.directoryExists?.(path) ?? false,
    getDirectories: (path) => host.getDirectories?.(path) ?? [],
    realpath: (path) => host.realpath?.(path) ?? path,
  };
}

/** Resolves one program's imports and type references as TypeScript does, and
 * records which files the imports lead to. */
export function createImportResolvers({
  host,
  ...project
}: Omit<ResolverInput, "host"> & {
  readonly host: ts.CompilerHost;
}): ImportResolvers {
  const input = { ...project, host: createLookupHost(project.state, host) };
  return {
    resolveModuleNameLiterals: createImportResolver(input),
    resolveTypeReferenceDirectiveReferences: createTypeReferenceResolver(input),
  };
}
