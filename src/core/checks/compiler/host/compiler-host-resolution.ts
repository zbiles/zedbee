import { resolve } from "node:path";
import * as ts from "typescript";
import { isContainedPath } from "../../../../shared/repository-path.js";
import {
  URL_SCHEME,
  WINDOWS_PATH as WINDOWS_DRIVE_PATH,
} from "../../project/import-specifier.js";
import {
  compilerNodeIdentity,
  dependencyFileAllowed,
  directoryKey,
  isSnapshotPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { dependencyResolutionContainingFile } from "../dependency-resolution-path.js";
import { packageName, typesPackageName } from "../../project/package-name.js";
import { linkedPackageHosts } from "../workspace-link.js";

/** The real path for one the compiler gave, which can be relative to the
 * project's lookup base and go through linked folders. */
type AbsolutePath = (path: string) => string;

interface ResolutionCaches {
  readonly snapshot: ts.ModuleResolutionCache;
  readonly installed: ts.ModuleResolutionCache;
}

/** How one program resolves modules. */
interface ModuleResolution {
  readonly state: SnapshotProgramState;
  readonly absolutePath: AbsolutePath;
  readonly moduleHost: ts.ModuleResolutionHost;
  readonly snapshotModuleHost: ts.ModuleResolutionHost;
  readonly cachesFor: (options: ts.CompilerOptions) => ResolutionCaches;
}

function isBareSpecifier(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  return (
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !WINDOWS_DRIVE_PATH.test(specifier) &&
    !URL_SCHEME.test(specifier)
  );
}

/** Sees the captured files and the installation. */
export function createModuleHost(
  state: SnapshotProgramState,
  absolutePath: AbsolutePath,
): ts.ModuleResolutionHost {
  const { repositoryRoot, packageRoot, typescriptLibraryRoot } = state;
  const { dependencies, files, snapshotDirectories } = state;
  return {
    fileExists: (path) => {
      const absolute = absolutePath(path);
      return files.has(absolute) || dependencyFileAllowed(state, absolute);
    },
    readFile: (path) => {
      const absolute = absolutePath(path);
      const local = files.get(absolute);
      if (local !== undefined) return local;
      return dependencyFileAllowed(state, absolute)
        ? dependencies.readFile(absolute)
        : undefined;
    },
    directoryExists: (path) => {
      const absolute = absolutePath(path);
      if (snapshotDirectories.has(directoryKey(absolute))) return true;
      if (isContainedPath(repositoryRoot, absolute)) return true;
      return (
        (isContainedPath(packageRoot, absolute) ||
          isContainedPath(typescriptLibraryRoot, absolute)) &&
        dependencies.directoryExists(absolute)
      );
    },
    getDirectories: (path) => {
      const absolute = absolutePath(path);
      return isContainedPath(repositoryRoot, absolute) ||
        isContainedPath(typescriptLibraryRoot, absolute)
        ? dependencies.getDirectories(absolute)
        : [];
    },
    realpath: (path) => {
      const absolute = absolutePath(path);
      return files.has(absolute) || isSnapshotPath(state, absolute)
        ? absolute
        : dependencies.realpath(absolute);
    },
  };
}

// Resolve project aliases and relative imports in the captured tree first.
// Installed packages are resolved separately from the original project path,
// so a snapshot's temporary location cannot select a different installation.
function createSnapshotModuleHost(
  { files, snapshotDirectories }: SnapshotProgramState,
  absolutePath: AbsolutePath,
): ts.ModuleResolutionHost {
  return {
    fileExists: (path) => files.has(absolutePath(path)),
    readFile: (path) => files.get(absolutePath(path)),
    directoryExists: (path) =>
      snapshotDirectories.has(directoryKey(absolutePath(path))),
    realpath: (path) => absolutePath(path),
  };
}

// Keep snapshot and installed-package lookups separate. A host belongs to a
// single immutable program; resolution caches must never outlive it or be
// shared with another snapshot or compiler-options object.
function createResolutionCaches(
  lookupDirectory: string,
): (options: ts.CompilerOptions) => ResolutionCaches {
  const resolutionCaches = new WeakMap<ts.CompilerOptions, ResolutionCaches>();
  return (resolutionOptions) => {
    let caches = resolutionCaches.get(resolutionOptions);
    if (caches === undefined) {
      const canonical = (name: string) => name;
      caches = {
        snapshot: ts.createModuleResolutionCache(
          lookupDirectory,
          canonical,
          resolutionOptions,
        ),
        installed: ts.createModuleResolutionCache(
          lookupDirectory,
          canonical,
          resolutionOptions,
        ),
      };
      resolutionCaches.set(resolutionOptions, caches);
    }
    return caches;
  };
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

/** One import, as TypeScript asks for it. */
interface ModuleRequest {
  readonly specifier: string;
  readonly containingFile: string;
  readonly redirectedReference: ts.ResolvedProjectReference | undefined;
  readonly resolutionOptions: ts.CompilerOptions;
  readonly mode: ts.ResolutionMode;
}

type ResolvedModule = ts.ResolvedModuleWithFailedLookupLocations;

/** Undefined unless the host has the linked package's file. */
function resolveLinked(
  request: ModuleRequest,
  host: ts.ModuleResolutionHost,
): ResolvedModule | undefined {
  const linked = ts.resolveModuleName(
    request.specifier,
    request.containingFile,
    { ...request.resolutionOptions, preserveSymlinks: false },
    host,
    undefined,
    request.redirectedReference,
    request.mode,
  );
  return linked.resolvedModule === undefined ? undefined : linked;
}

/** Undefined unless the import names an installed package. */
function resolveInstalled(
  { state, absolutePath, moduleHost, cachesFor }: ModuleResolution,
  { specifier, resolutionOptions, redirectedReference, mode }: ModuleRequest,
  installedFile: string,
): ResolvedModule | undefined {
  const installed = ts.resolveModuleName(
    specifier,
    installedFile,
    resolutionOptions,
    moduleHost,
    cachesFor(resolutionOptions).installed,
    redirectedReference,
    mode,
  );
  const file = installed.resolvedModule?.resolvedFileName;
  return file !== undefined &&
    state.dependencies.packageFileExists(absolutePath(file))
    ? installed
    : undefined;
}

/** Finds a package that is not among the captured files. */
function resolvePackage(
  resolution: ModuleResolution,
  request: ModuleRequest,
  installedFile: string,
): ResolvedModule | undefined {
  const { state, snapshotModuleHost } = resolution;
  const hosts = linkedPackageHosts(
    { ...state, snapshotHost: snapshotModuleHost },
    request.specifier,
    installedFile,
  );
  if (hosts !== undefined) {
    const linked = resolveLinked(request, hosts.snapshot);
    if (linked !== undefined) return linked;
    // No version of the package has the file, so the import itself is wrong.
    // One that only the working copy has, such as build output, goes on to the
    // installed lookup, which refuses it and leaves the check incomplete.
    if (
      hosts.workingCopy !== undefined &&
      resolveLinked(request, hosts.workingCopy) === undefined
    )
      return undefined;
  }
  return resolveInstalled(resolution, request, installedFile);
}

const JAVASCRIPT = /^\.[cm]?jsx?$/u;

/**
 * Prefers a package's separate `@types` over its JavaScript, as TypeScript does.
 * A linked package and its types are found in different places, so one lookup
 * cannot see both.
 */
function resolveTypedPackage(
  resolution: ModuleResolution,
  request: ModuleRequest,
  installedFile: string,
): ResolvedModule | undefined {
  const { specifier } = request;
  const found = resolvePackage(resolution, request, installedFile);
  const name = packageName(specifier);
  const extension = found?.resolvedModule?.extension;
  if (
    name === undefined ||
    (extension !== undefined && !JAVASCRIPT.test(extension))
  )
    return found;
  const types = typesPackageName(name) + specifier.slice(name.length);
  return (
    resolvePackage(
      resolution,
      { ...request, specifier: types },
      installedFile,
    ) ?? found
  );
}

/** Resolves one import: captured files first, then linked workspaces, then
 * installed packages. */
function resolveSpecifier(
  resolution: ModuleResolution,
  request: ModuleRequest,
): ResolvedModule {
  const { state, absolutePath, moduleHost, snapshotModuleHost } = resolution;
  const { specifier, containingFile, resolutionOptions } = request;
  const caches = resolution.cachesFor(resolutionOptions);
  const fromSnapshot = state.files.has(absolutePath(containingFile));
  let resolved: ResolvedModule | undefined = ts.resolveModuleName(
    specifier,
    containingFile,
    resolutionOptions,
    fromSnapshot ? snapshotModuleHost : moduleHost,
    fromSnapshot ? caches.snapshot : caches.installed,
    request.redirectedReference,
    request.mode,
  );
  if (resolved.resolvedModule === undefined) {
    if (!isBareSpecifier(specifier)) return resolved;
    const installedFile = dependencyResolutionContainingFile(
      state.repositoryRoot,
      state.snapshotRoot,
      containingFile,
      state.workspaceAlias,
    );
    resolved = fromSnapshot
      ? resolveTypedPackage(resolution, request, installedFile)
      : resolveInstalled(resolution, request, installedFile);
  }
  if (resolved?.resolvedModule === undefined)
    return { resolvedModule: undefined };
  rememberEdge(state, containingFile, resolved.resolvedModule.resolvedFileName);
  return resolved;
}

/**
 * Resolves the `types` list and `/// <reference types>` comments. A snapshot has
 * no `node_modules`, so names it cannot find are looked up from the project.
 */
export function createTypeReferenceResolver(
  state: SnapshotProgramState,
  absolutePath: AbsolutePath,
  moduleHost: ts.ModuleResolutionHost,
  setsTypeRoots: boolean,
): NonNullable<ts.CompilerHost["resolveTypeReferenceDirectiveReferences"]> {
  const snapshotHost = createSnapshotModuleHost(state, absolutePath);
  return (references, containingFile, redirectedReference, options, source) => {
    // TypeScript looks for the `types` list among installed packages only when
    // the project has no `typeRoots`. Ours stand in for the default ones.
    const installedOptions = { ...options };
    if (!setsTypeRoots) delete installedOptions.typeRoots;
    const installedFile = dependencyResolutionContainingFile(
      state.repositoryRoot,
      state.snapshotRoot,
      containingFile,
      state.workspaceAlias,
    );
    return references.map((reference) => {
      const [name, mode] =
        typeof reference === "string"
          ? [reference, undefined]
          : [
              reference.fileName,
              reference.resolutionMode ?? source?.impliedNodeFormat,
            ];
      const resolveFrom = (
        from: string,
        lookupOptions: ts.CompilerOptions,
        host = moduleHost,
      ) =>
        ts.resolveTypeReferenceDirective(
          name,
          from,
          lookupOptions,
          host,
          redirectedReference,
          undefined,
          mode,
        );
      const found = resolveFrom(containingFile, options);
      if (
        found.resolvedTypeReferenceDirective !== undefined ||
        !isSnapshotPath(state, containingFile)
      )
        return found;
      const linkHost = linkedPackageHosts(
        { ...state, snapshotHost },
        name,
        installedFile,
      )?.snapshot;
      const linked =
        linkHost &&
        resolveFrom(
          containingFile,
          { ...installedOptions, preserveSymlinks: false },
          linkHost,
        );
      return linked?.resolvedTypeReferenceDirective === undefined
        ? resolveFrom(installedFile, installedOptions)
        : linked;
    });
  };
}

/** Builds one program's `resolveModuleNameLiterals`, with its own caches. */
export function createModuleResolver(
  state: SnapshotProgramState,
  lookupDirectory: string,
  absolutePath: AbsolutePath,
  moduleHost: ts.ModuleResolutionHost,
): NonNullable<ts.CompilerHost["resolveModuleNameLiterals"]> {
  const resolution: ModuleResolution = {
    state,
    absolutePath,
    moduleHost,
    snapshotModuleHost: createSnapshotModuleHost(state, absolutePath),
    cachesFor: createResolutionCaches(lookupDirectory),
  };
  return (
    moduleLiterals,
    containingFile,
    redirectedReference,
    resolutionOptions,
    containingSourceFile,
  ) =>
    moduleLiterals.map((literal) =>
      resolveSpecifier(resolution, {
        specifier: literal.text,
        containingFile,
        redirectedReference,
        resolutionOptions,
        mode: ts.getModeForUsageLocation(
          containingSourceFile,
          literal,
          resolutionOptions,
        ),
      }),
    );
}
