import { defined } from "../../../../shared/defined.js";
import { filterCapturedCompilerFiles } from "../captured-directory.js";
import { prepareProjectOptions } from "./compiler-host-options.js";
import {
  createModuleHost,
  createModuleResolver,
  isBareSpecifier,
} from "./compiler-host-resolution.js";
import {
  captureSnapshotFiles,
  dependencyFileAllowed,
  indexSnapshotDirectories,
  repositoryPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import type { WorkspaceDirectoryAlias } from "../dependency-resolution-path.js";
import { CapturedDependencies } from "../../cache/captured-dependencies.js";
import { normalizeRepositoryPath } from "../../../../shared/repository-path.js";
import { dirname, isAbsolute, resolve } from "node:path";
import * as ts from "typescript";
import {
  namesNoRepositoryFile,
  WINDOWS_PATH as WINDOWS_DRIVE_PATH,
} from "../../project/import-specifier.js";
import { containedRelativeRequest } from "../config/config-requests.js";
import {
  analysisKey,
  analysisStore,
} from "../../../findings/analysis-reuse.js";
import {
  captureAnalysisDependencies,
  compilerPrograms,
  isRetainedCompilerCapture,
} from "../reuse-inputs.js";

const resolvedDependencies = new WeakMap<
  ts.Program,
  ReadonlyMap<string, ReadonlySet<string>>
>();

export function programResolvedDependencies(
  program: ts.Program,
): ReadonlyMap<string, ReadonlySet<string>> | undefined {
  return resolvedDependencies.get(program);
}

export type CompilerProgramPurpose = "types" | "lint" | "standalone";

export interface SnapshotProgramInput {
  readonly reusePurpose?: CompilerProgramPurpose;
  readonly repositoryRoot: string;
  readonly snapshotRoot?: string;
  readonly workspaceAlias?: WorkspaceDirectoryAlias;
  readonly files: Readonly<Record<string, string>>;
  readonly rootNames: readonly string[];
  readonly options: ts.CompilerOptions;
  readonly projectReferences?: readonly ts.ProjectReference[];
  readonly dependencies?: CapturedDependencies;
}

interface SnapshotProgram {
  readonly program: ts.Program;
  readonly programs: readonly ts.Program[];
  readonly localReads: readonly string[];
  readonly packageReads: readonly string[];
  readonly writes: readonly string[];
}

function validateProjectSpecifier(sourcePath: string, specifier: string): void {
  if (isBareSpecifier(specifier)) return;
  if (
    containedRelativeRequest(normalizeRepositoryPath(sourcePath), specifier) ===
    undefined
  ) {
    throw new TypeError("Unsafe TypeScript module path");
  }
}

const validatedSpecifierRecords = new WeakSet<
  Readonly<Record<string, string>>
>();

/** Rejects unsafe relative specifiers; a frozen record is checked only once. */
function validateProjectSpecifiers(
  files: Readonly<Record<string, string>>,
): void {
  if (validatedSpecifierRecords.has(files)) return;
  for (const [path, source] of Object.entries(files)) {
    const preprocessed = ts.preProcessFile(source, true, true);
    for (const reference of preprocessed.importedFiles) {
      if (!namesNoRepositoryFile(reference.fileName))
        validateProjectSpecifier(path, reference.fileName);
    }
    for (const reference of preprocessed.referencedFiles) {
      validateProjectSpecifier(path, reference.fileName);
    }
  }
  // A mutable record could gain an unsafe specifier later; only cache frozen ones.
  if (Object.isFrozen(files)) validatedSpecifierRecords.add(files);
}

export function createSnapshotProgram(
  input: SnapshotProgramInput,
): SnapshotProgram {
  const dependencies =
    input.dependencies ??
    captureAnalysisDependencies({ repositoryRoot: input.repositoryRoot });
  const store = isRetainedCompilerCapture(dependencies)
    ? analysisStore<{
        result: SnapshotProgram;
        dependencies: CapturedDependencies;
      }>(compilerPrograms)
    : undefined;
  const key =
    store === undefined
      ? undefined
      : analysisKey({ ...input, dependencies: undefined });
  if (key !== undefined) {
    const previous = store!.get(key);
    const manifest = dependencies.manifest();
    if (
      previous?.dependencies === dependencies &&
      manifest !== undefined &&
      dependencies.validate(manifest)
    )
      return previous.result;
  }
  const result = createFreshSnapshotProgram({ ...input, dependencies });
  if (key !== undefined && dependencies.manifest() !== undefined) {
    const estimatedBytes = result.programs.reduce(
      (bytes, program) =>
        bytes +
        program
          .getSourceFiles()
          .reduce((size, source) => size + source.text.length * 32 + 4096, 0),
      0,
    );
    store!.set(key, { result, dependencies }, estimatedBytes);
  }
  return result;
}

/**
 * Where a program resolves relative paths from. TypeScript also probes from
 * here when it suggests an import, including a `pathsBasePath` inherited from
 * another config, so each referenced project needs its own.
 */
function programDirectory(
  snapshotRoot: string,
  { baseUrl, configFilePath, paths, pathsBasePath }: ts.CompilerOptions,
): string {
  const configDirectory =
    typeof configFilePath === "string"
      ? dirname(resolve(snapshotRoot, configFilePath))
      : snapshotRoot;
  return resolve(
    configDirectory,
    baseUrl ??
      (paths !== undefined && typeof pathsBasePath === "string"
        ? pathsBasePath
        : configDirectory),
  );
}

function createHost(
  state: SnapshotProgramState,
  projectOptions: ts.CompilerOptions,
): ts.CompilerHost {
  const { snapshotRoot, files, dependencies } = state;
  const lookupDirectory = programDirectory(snapshotRoot, projectOptions);
  const absolutePath = (path: string): string => resolve(lookupDirectory, path);
  const defaultHost = ts.createCompilerHost(projectOptions, true);
  const moduleHost = createModuleHost(state, absolutePath);
  // `createProgram` reads this switch, though only the watch host declares it.
  const host: ts.CompilerHost &
    Pick<
      ts.WatchCompilerHost<ts.BuilderProgram>,
      "useSourceOfProjectReferenceRedirect"
    > = {
    ...defaultHost,
    // Snapshots hold tracked files, so a referenced project's build output is
    // never there. Read its sources instead, as editors do.
    useSourceOfProjectReferenceRedirect: () => true,
    getCurrentDirectory: () => lookupDirectory,
    fileExists: moduleHost.fileExists,
    readFile(path) {
      const absolute = absolutePath(path);
      const local = files.get(absolute);
      if (local !== undefined) {
        const relativePath = repositoryPath(snapshotRoot, absolute);
        if (relativePath !== undefined) state.localReads.add(relativePath);
        return local;
      }
      if (dependencyFileAllowed(state, absolute)) {
        state.packageReads.add(absolute);
        return dependencies.readFile(absolute);
      }
      return undefined;
    },
    getSourceFile(path, languageVersion) {
      const source = host.readFile(path);
      if (source === undefined) return undefined;
      return ts.createSourceFile(
        absolutePath(path),
        source,
        languageVersion,
        true,
      );
    },
    directoryExists: (path) => moduleHost.directoryExists?.(path) ?? false,
    getDirectories: (path) => moduleHost.getDirectories?.(path) ?? [],
    realpath: (path) => moduleHost.realpath?.(path) ?? path,
    readDirectory(rootDir, extensions, excludes, includes, depth) {
      return filterCapturedCompilerFiles(files.keys(), absolutePath(rootDir), {
        extensions,
        excludes,
        includes,
        depth,
      });
    },
    writeFile(path) {
      state.writes.push(path);
    },
    resolveModuleNameLiterals: createModuleResolver(
      state,
      lookupDirectory,
      absolutePath,
      moduleHost,
    ),
  };
  return host;
}

/** Maps a root name to its captured file, rejecting any path that could leave
 * the snapshot. */
function capturedRootName(
  { snapshotRoot, files }: SnapshotProgramState,
  path: string,
): string {
  const normalizedPath = normalizeRepositoryPath(path);
  if (
    normalizedPath.length === 0 ||
    normalizedPath.includes("\\") ||
    normalizedPath.split("/").includes("..") ||
    isAbsolute(normalizedPath) ||
    WINDOWS_DRIVE_PATH.test(normalizedPath)
  ) {
    throw new TypeError("Unsafe TypeScript source path");
  }
  const absolute = resolve(snapshotRoot, ...normalizedPath.split("/"));
  if (!files.has(absolute)) {
    throw new TypeError("Unavailable TypeScript source path");
  }
  return absolute;
}

/**
 * Appends a program for each project reachable through references, once. A
 * project comes before those that reference it: they contain its sources too,
 * and typed lint takes a file from the first program that has it.
 */
function addReferencedPrograms(
  state: SnapshotProgramState,
  programs: ts.Program[],
  visitedReferences: Set<string>,
  references: readonly (ts.ResolvedProjectReference | undefined)[] | undefined,
): void {
  for (const reference of references ?? []) {
    if (reference === undefined) continue;
    const configPath = reference.sourceFile.fileName;
    if (visitedReferences.has(configPath)) continue;
    visitedReferences.add(configPath);
    const referencedOptions = prepareProjectOptions(
      state,
      reference.commandLine.options,
      reference.commandLine.fileNames,
    );
    const referencedProgram = ts.createProgram({
      rootNames: reference.commandLine.fileNames,
      options: referencedOptions,
      host: createHost(state, referencedOptions),
      ...defined({
        projectReferences: reference.commandLine.projectReferences,
      }),
    });
    addReferencedPrograms(
      state,
      programs,
      visitedReferences,
      referencedProgram.getResolvedProjectReferences(),
    );
    programs.push(referencedProgram);
  }
}

function createFreshSnapshotProgram(
  input: SnapshotProgramInput,
): SnapshotProgram {
  const repositoryRoot = resolve(input.repositoryRoot);
  const snapshotRoot = resolve(input.snapshotRoot ?? repositoryRoot);
  const dependencies =
    input.dependencies ?? new CapturedDependencies({ repositoryRoot });
  const files = captureSnapshotFiles(snapshotRoot, input.files);
  const snapshotDirectories = indexSnapshotDirectories(files);
  validateProjectSpecifiers(input.files);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    skipLibCheck: true,
    ...input.options,
    noEmit: true,
    incremental: false,
    composite: false,
  };
  const state: SnapshotProgramState = {
    repositoryRoot,
    snapshotRoot,
    packageRoot: resolve(repositoryRoot, "node_modules"),
    typescriptLibraryRoot: dirname(ts.getDefaultLibFilePath(options)),
    workspaceAlias: input.workspaceAlias,
    dependencies,
    files,
    snapshotDirectories,
    localReads: new Set(),
    packageReads: new Set(),
    writes: [],
    edges: new Map(),
  };
  const rootNames = input.rootNames.map((path) =>
    capturedRootName(state, path),
  );
  const preparedOptions = prepareProjectOptions(
    state,
    options,
    rootNames,
    true,
  );
  const program = ts.createProgram({
    rootNames,
    options: preparedOptions,
    host: createHost(state, preparedOptions),
    ...(input.projectReferences === undefined
      ? {}
      : { projectReferences: [...input.projectReferences] }),
  });
  const programs: ts.Program[] = [];
  addReferencedPrograms(
    state,
    programs,
    new Set(),
    program.getResolvedProjectReferences(),
  );
  programs.push(program);
  for (const item of programs) resolvedDependencies.set(item, state.edges);
  return {
    program,
    programs: Object.freeze(programs),
    localReads: Object.freeze([...state.localReads].sort()),
    packageReads: Object.freeze([...state.packageReads].sort()),
    writes: Object.freeze(state.writes),
  };
}
