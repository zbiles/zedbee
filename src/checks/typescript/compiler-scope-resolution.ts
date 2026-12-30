import { isBuiltin } from "node:module";
import { dirname, resolve, relative, sep, isAbsolute } from "node:path";
import type * as Typescript from "typescript";
import { isContainedPath as within } from "../../shared/repository-path.js";
import type { selectedTypeScriptPathMapping } from "./aliases.js";
import { isPackageSpecifier } from "./compiler-scope-session.js";
import {
  resolveSnapshotMetadata,
  SnapshotLookup,
  snapshotRelative,
  type SnapshotScope,
} from "./compiler-scope-snapshot.js";
import { dependencyResolutionContainingFile } from "./dependency-resolution-path.js";

export interface ResolutionHosts {
  readonly libraryRoot: string;
  /** Sees only the captured snapshot. */
  readonly snapshotHost: Typescript.ModuleResolutionHost;
  /** Also sees installed packages and the TypeScript library. */
  readonly host: Typescript.ModuleResolutionHost;
}

/** One project's compiler graph, and the files still to visit in it. */
export interface ProjectGraph {
  readonly scope: SnapshotScope;
  readonly hosts: ResolutionHosts;
  readonly selectPathMapping: typeof selectedTypeScriptPathMapping;
  /** The workspace's own sources; any other snapshot file is a dependency. */
  readonly allowed: ReadonlySet<string>;
  readonly configPath: string;
  readonly options: Typescript.CompilerOptions;
  /** `options` with the installed type roots made explicit. */
  readonly prepared: Typescript.CompilerOptions;
  readonly pending: string[];
  readonly seen: Set<string>;
}

type PathMapping = ReturnType<typeof selectedTypeScriptPathMapping>;

/** Undefined means the path is outside the snapshot's own files. */
function snapshotFile(scope: SnapshotScope, path: string): boolean | undefined {
  const { inspection, inventory, absentPaths } = scope;
  const absolute = resolve(path);
  if (inventory.has(absolute)) return true;
  if (
    !within(inspection.snapshotRoot, absolute) ||
    relative(inspection.snapshotRoot, absolute)
      .split(sep)
      .includes("node_modules")
  )
    return undefined;
  if (!absentPaths.has(absolute)) throw new SnapshotLookup(absolute);
  return false;
}

function snapshotDirectory(
  scope: SnapshotScope,
  path: string,
): boolean | undefined {
  const { inspection, inventory, absentPaths, directories } = scope;
  const absolute = resolve(path);
  if (directories.has(absolute)) return true;
  if (inventory.has(absolute) || absentPaths.has(absolute)) return false;
  if (
    within(inspection.snapshotRoot, absolute) &&
    !relative(inspection.snapshotRoot, absolute)
      .split(sep)
      .includes("node_modules")
  )
    throw new SnapshotLookup(absolute);
  return undefined;
}

function snapshotRead(scope: SnapshotScope, path: string): string | undefined {
  if (
    scope.session.changes.localNpmInputs.has(
      snapshotRelative(scope, resolve(path)),
    )
  )
    throw Error("Resolution uses a changed package manifest");
  snapshotFile(scope, path);
  return scope.texts.get(resolve(path));
}

export function createResolutionHosts(scope: SnapshotScope): ResolutionHosts {
  const { context, captured, dependencies, ts } = scope.session;
  const snapshotHost: Typescript.ModuleResolutionHost = {
    fileExists: (path) => snapshotFile(scope, path) ?? false,
    readFile: (path) => snapshotRead(scope, path),
    directoryExists: (path) => snapshotDirectory(scope, path) ?? false,
    realpath: (path) => resolve(path),
  };
  const libraryRoot = dirname(ts.getDefaultLibFilePath({}));
  const dependencyPath = (path: string) =>
    within(context.repositoryRoot, resolve(path)) ||
    within(libraryRoot, resolve(path));
  const host: Typescript.ModuleResolutionHost = {
    fileExists: (path) =>
      snapshotFile(scope, path) ??
      (dependencyPath(path) && captured(() => dependencies.fileExists(path))),
    readFile: (path) =>
      snapshotRead(scope, path) ??
      (dependencyPath(path)
        ? captured(() => dependencies.readCapturedFile(path))
        : undefined),
    directoryExists: (path) =>
      snapshotDirectory(scope, path) ??
      (within(context.repositoryRoot, resolve(path)) ||
        (within(libraryRoot, resolve(path)) &&
          captured(() => dependencies.directoryExists(path)))),
    getDirectories: (path) =>
      dependencyPath(path)
        ? captured(() => dependencies.getDirectories(path))
        : [],
    realpath: (path) =>
      scope.inventory.has(resolve(path))
        ? resolve(path)
        : captured(() => dependencies.realpath(path)),
  };
  return { libraryRoot, snapshotHost, host };
}

/** Finds a compiler library file. False means a separately locked project's
 * library is absent; undefined means the library cannot be proven. */
export function resolveLibrary(
  graph: ProjectGraph,
  fileName: string,
): string | false | undefined {
  const { context, captured, charge, dependencies, separateInstall } =
    graph.scope.session;
  charge();
  if (!/^lib\.[a-z0-9.]+\.d\.ts$/u.test(fileName)) return undefined;
  const name = fileName.slice(4, -5);
  let directory = resolve(context.repositoryRoot, dirname(graph.configPath));
  while (within(context.repositoryRoot, directory)) {
    if (
      captured(() =>
        dependencies.fileExists(
          resolve(
            directory,
            "node_modules",
            `@typescript/lib-${name.split(".")[0]}`,
            "package.json",
          ),
        ),
      )
    )
      return undefined;
    if (directory === resolve(context.repositoryRoot)) break;
    directory = dirname(directory);
  }
  const file = resolve(graph.hosts.libraryRoot, fileName);
  return captured(() => dependencies.fileExists(file))
    ? file
    : separateInstall
      ? false
      : undefined;
}

// A wildcard declaration can make TypeScript resolve an asset import to
// a declaration instead of the asset itself. Keep direct changed assets
// active even when the compiler does not read their bytes.
function rejectChangedAsset(
  scope: SnapshotScope,
  specifier: string,
  from: string,
): void {
  if (!specifier.startsWith(".")) return;
  const candidate = snapshotRelative(scope, resolve(dirname(from), specifier));
  if (scope.session.changes.unclassifiedPaths.has(candidate))
    throw Error("Import references a changed asset");
}

/** Resolves in the snapshot first, then in the installed packages. */
function resolveInMode(
  graph: ProjectGraph,
  specifier: string,
  from: string,
  mode: Typescript.ResolutionMode,
): string | undefined {
  const { scope, prepared } = graph;
  const { snapshotHost, host } = graph.hosts;
  const { context, captured, charge, dependencies, ts } = scope.session;
  charge();
  rejectChangedAsset(scope, specifier, from);
  const builtin = isBuiltin(specifier);
  if (
    specifier.includes("\\") ||
    (!builtin && /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(specifier)) ||
    isAbsolute(specifier)
  )
    return undefined;
  const local = ts.resolveModuleName(
    specifier,
    from,
    prepared,
    scope.inventory.has(from) ? snapshotHost : host,
    undefined,
    undefined,
    mode,
  ).resolvedModule;
  if (local !== undefined) return local.resolvedFileName;
  if (builtin) {
    charge();
    return ts.resolveTypeReferenceDirective(
      "node",
      resolve(context.repositoryRoot, graph.configPath),
      prepared,
      host,
    ).resolvedTypeReferenceDirective?.resolvedFileName;
  }
  if (specifier.startsWith(".")) return undefined;
  const synthetic = dependencyResolutionContainingFile(
    context.repositoryRoot,
    scope.inspection.snapshotRoot,
    from,
  );
  const installed = ts.resolveModuleName(
    specifier,
    synthetic,
    prepared,
    host,
    undefined,
    undefined,
    mode,
  ).resolvedModule;
  return installed !== undefined &&
    captured(() => dependencies.packageFileExists(installed.resolvedFileName))
    ? installed.resolvedFileName
    : undefined;
}

/** Selects the specifier's `paths` mapping, charging for it only once. */
function pathMappingLookup(
  graph: ProjectGraph,
  specifier: string,
): () => PathMapping {
  const { options, selectPathMapping } = graph;
  const { charge } = graph.scope.session;
  let evaluatedMapping = false;
  let mapping: PathMapping;
  return () => {
    if (!evaluatedMapping) {
      evaluatedMapping = true;
      if (options.paths) {
        charge(Object.keys(options.paths).length);
        mapping = selectPathMapping(options.paths, specifier);
        if (mapping) charge(mapping.targets.length);
      }
    }
    return mapping;
  };
}

/** Whether `paths` or `baseUrl` can lead the specifier to a changed asset. */
function mapsToChangedAsset(
  graph: ProjectGraph,
  specifier: string,
  getMapping: () => PathMapping,
): boolean {
  const { scope, options } = graph;
  const { changes } = scope.session;
  const pathsBasePath = (
    options as Typescript.CompilerOptions & { pathsBasePath?: string }
  ).pathsBasePath;
  const base =
    options.baseUrl ??
    pathsBasePath ??
    resolve(scope.inspection.snapshotRoot, dirname(graph.configPath));
  const mapping = getMapping();
  const candidates =
    mapping?.targets.map((target) =>
      target.replace("*", mapping.capture ?? ""),
    ) ?? [];
  if (options.baseUrl) candidates.push(specifier);
  return candidates.some((candidate) =>
    changes.unclassifiedPaths.has(
      snapshotRelative(scope, resolve(base, candidate)),
    ),
  );
}

/** Every file the specifier can load, as an import or a require. Undefined
 * means the edge cannot be proven; an empty list means it reaches no file. */
export async function resolveModule(
  graph: ProjectGraph,
  specifier: string,
  from: string,
  styleSideEffect = false,
): Promise<readonly string[] | undefined> {
  const { scope } = graph;
  const { changes, separateInstall, ts } = scope.session;
  const getMapping = pathMappingLookup(graph, specifier);
  if (
    changes.unclassifiedPaths.size > 0 &&
    !specifier.startsWith(".") &&
    mapsToChangedAsset(graph, specifier, getMapping)
  )
    return undefined;
  const imports = await resolveSnapshotMetadata(scope, () =>
    resolveInMode(graph, specifier, from, ts.ModuleKind.ESNext),
  );
  const requires = await resolveSnapshotMetadata(scope, () =>
    resolveInMode(graph, specifier, from, ts.ModuleKind.CommonJS),
  );
  if (imports !== undefined && requires !== undefined)
    return [...new Set([imports, requires])];
  // Vite-style side-effect CSS imports can be unresolved by the TS
  // resolver. The actual CSS bytes and all resolution probes must still
  // be witnessed; declaration resolutions follow the normal graph.
  if (
    imports === undefined &&
    requires === undefined &&
    styleSideEffect &&
    scope.localStyleInputs.has(resolve(dirname(from), specifier))
  )
    return [];
  if (
    separateInstall &&
    imports === undefined &&
    requires === undefined &&
    (isBuiltin(specifier) || isPackageSpecifier(specifier))
  ) {
    if (getMapping() !== undefined) return undefined;
    return [];
  }
  return undefined;
}
