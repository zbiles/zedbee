import { defined } from "#src/shared/defined.js";
import { filterCapturedCompilerFiles } from "../captured-directory.js";
import { prepareProjectOptions } from "./compiler-host-options.js";
import { createModuleHost } from "./module-host.js";
import { createImportResolvers } from "./import-resolution.js";
import { installedPath, listInstalledFiles } from "./installed-paths.js";
import {
  captureSnapshotFiles,
  dependencyFileAllowed,
  indexSnapshotDirectories,
  repositoryPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { sharedParser } from "./parsed-files.js";
import { rememberOutputs } from "./project-outputs.js";
import { LinkedFolders } from "../linked-folders.js";
import type { WorkspaceDirectoryAlias } from "../dependency-resolution-path.js";
import { CapturedDependencies } from "#src/core/checks/cache/captured-dependencies.js";
import { normalizeRepositoryPath } from "#src/shared/repository-path.js";
import { dirname, isAbsolute, resolve } from "node:path";
import * as ts from "typescript";
import { WINDOWS_PATH as WINDOWS_DRIVE_PATH } from "#src/core/checks/project/import-specifier.js";

const DECLARATION_FILE = /\.d\.[cm]?ts$/u;

const programStates = new WeakMap<ts.Program, SnapshotProgramState>();

export function programResolvedDependencies(
  program: ts.Program,
): ReadonlyMap<string, ReadonlySet<string>> | undefined {
  return programStates.get(program)?.edges;
}

/** Where a program's file really is, when a linked folder led to it. */
export function programRealPath(program: ts.Program, fileName: string): string {
  const path = resolve(fileName);
  return programStates.get(program)?.linkedFolders.realPath(path) ?? path;
}

export interface SnapshotProgramInput {
  readonly repositoryRoot: string;
  readonly snapshotRoot?: string;
  readonly workspaceAlias?: WorkspaceDirectoryAlias;
  readonly files: Readonly<Record<string, string>>;
  readonly linkedFolders?: LinkedFolders;
  readonly rootNames: readonly string[];
  /** The project's own patterns, which can name installed files. */
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly options: ts.CompilerOptions;
  readonly projectReferences?: readonly ts.ProjectReference[];
  readonly jsDocParsingMode?: ts.JSDocParsingMode | undefined;
  readonly dependencies?: CapturedDependencies;
}

interface SnapshotProgram {
  readonly program: ts.Program;
  readonly programs: readonly ts.Program[];
  readonly localReads: readonly string[];
  readonly packageReads: readonly string[];
  readonly writes: readonly string[];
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

/** Reads a file for a program, and records that the program used it. */
function readProgramFile(
  state: SnapshotProgramState,
  path: string,
): string | undefined {
  const local = state.files.get(path);
  if (local !== undefined) {
    const relativePath = repositoryPath(state.snapshotRoot, path);
    if (relativePath !== undefined) state.localReads.add(relativePath);
    return local;
  }
  if (!dependencyFileAllowed(state, path)) return undefined;
  state.packageReads.add(path);
  return state.dependencies.readFile(path);
}

function createHost(
  state: SnapshotProgramState,
  projectOptions: ts.CompilerOptions,
  setsTypeRoots: boolean,
): ts.CompilerHost {
  const { snapshotRoot, files, linkedFolders } = state;
  const lookupDirectory = programDirectory(snapshotRoot, projectOptions);
  const absolutePath = (path: string): string =>
    linkedFolders.realPath(resolve(lookupDirectory, path));
  const defaultHost = ts.createCompilerHost(projectOptions, true);
  const moduleHost = createModuleHost(state, absolutePath);
  const parseOnce = sharedParser(state.dependencies, projectOptions);
  // `createProgram` reads this switch, though only the watch host declares it.
  const host: ts.CompilerHost &
    Pick<
      ts.WatchCompilerHost<ts.BuilderProgram>,
      "useSourceOfProjectReferenceRedirect"
    > = {
    ...defaultHost,
    ...moduleHost,
    ...defined({ jsDocParsingMode: state.jsDocParsingMode }),
    // Captured paths match exactly, whatever the disk does. Otherwise
    // TypeScript lower-cases some lookups, which then miss the snapshot.
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (name) => name,
    // Snapshots hold tracked files, so a referenced project's build output is
    // never there. Read its sources instead, as editors do.
    useSourceOfProjectReferenceRedirect: () => true,
    getCurrentDirectory: () => lookupDirectory,
    readFile: (path) => readProgramFile(state, moduleHost.realpath(path)),
    getSourceFile(path, parseOptions) {
      const source = host.readFile(path);
      if (source === undefined) return undefined;
      const absolute = absolutePath(path);
      const isOwnFile = files.has(absolute);
      const parse = () =>
        ts.createSourceFile(
          absolute,
          source,
          parseOptions,
          // Lint reads parents before the checker sets them. It never lints the
          // installed files, which are most of a program.
          isOwnFile,
        );
      if (isOwnFile || !DECLARATION_FILE.test(absolute)) return parse();
      const format =
        typeof parseOptions === "object"
          ? parseOptions.impliedNodeFormat
          : undefined;
      return parseOnce({ name: path, absolute, source, format }, parse);
    },
    readDirectory(rootDir, extensions, excludes, includes, depth) {
      const root = resolve(lookupDirectory, rootDir);
      const query = { extensions, excludes, includes, depth };
      return [
        ...filterCapturedCompilerFiles(
          { paths: files.keys(), linkedFolders },
          root,
          query,
        ),
        ...listInstalledFiles(state, root, query),
      ];
    },
    writeFile(path) {
      state.writes.push(path);
    },
  };
  return Object.assign(
    host,
    createImportResolvers({ state, lookupDirectory, host, setsTypeRoots }),
  );
}

/** Maps a root name to its captured file, rejecting any path that could leave
 * the snapshot. */
function capturedRootName(state: SnapshotProgramState, path: string): string {
  const { snapshotRoot, files, linkedFolders } = state;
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
  if (files.has(linkedFolders.realPath(absolute))) return absolute;
  const installed = installedPath(state, absolute);
  if (
    installed === undefined ||
    !(files.has(installed) || dependencyFileAllowed(state, installed))
  )
    throw new TypeError("Unavailable TypeScript source path");
  return installed;
}

const TYPESCRIPT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

/** Installed files that the project includes, such as a test runner's types. */
function installedRootNames(
  state: SnapshotProgramState,
  { include, exclude, options }: SnapshotProgramInput,
): readonly string[] {
  if (typeof options.configFilePath !== "string") return [];
  return listInstalledFiles(state, dirname(options.configFilePath), {
    extensions: TYPESCRIPT_EXTENSIONS,
    excludes: exclude,
    includes: include,
    depth: undefined,
  }).map((path) => installedPath(state, path) ?? path);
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
    rememberOutputs(state, reference.commandLine);
    const referencedOptions = prepareProjectOptions(
      state,
      reference.commandLine.options,
      reference.commandLine.fileNames,
    );
    const referencedProgram = ts.createProgram({
      rootNames: reference.commandLine.fileNames,
      options: referencedOptions,
      host: createHost(
        state,
        referencedOptions,
        reference.commandLine.options.typeRoots !== undefined,
      ),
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

export function createSnapshotProgram(
  input: SnapshotProgramInput,
): SnapshotProgram {
  const repositoryRoot = resolve(input.repositoryRoot);
  const snapshotRoot = resolve(input.snapshotRoot ?? repositoryRoot);
  const dependencies =
    input.dependencies ?? new CapturedDependencies({ repositoryRoot });
  const files = captureSnapshotFiles(snapshotRoot, input.files);
  const snapshotDirectories = indexSnapshotDirectories(files);
  const state: SnapshotProgramState = {
    repositoryRoot,
    snapshotRoot,
    packageRoot: resolve(repositoryRoot, "node_modules"),
    typescriptLibraryRoot: dirname(ts.getDefaultLibFilePath(input.options)),
    workspaceAlias: input.workspaceAlias,
    dependencies,
    jsDocParsingMode: input.jsDocParsingMode,
    files,
    // Packages are looked up from the working copy, which has the same links.
    linkedFolders: (input.linkedFolders ?? new LinkedFolders()).alsoBelow(
      snapshotRoot,
      repositoryRoot,
    ),
    snapshotDirectories,
    localReads: new Set(),
    packageReads: new Set(),
    writes: [],
    edges: new Map(),
  };
  const rootNames = [
    ...input.rootNames.map((path) => capturedRootName(state, path)),
    ...installedRootNames(state, input),
  ];
  const preparedOptions = prepareProjectOptions(
    state,
    input.options,
    rootNames,
    true,
  );
  const program = ts.createProgram({
    rootNames,
    options: preparedOptions,
    host: createHost(
      state,
      preparedOptions,
      input.options.typeRoots !== undefined,
    ),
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
  for (const item of programs) programStates.set(item, state);
  return {
    program,
    programs: Object.freeze(programs),
    localReads: Object.freeze([...state.localReads].sort()),
    packageReads: Object.freeze([...state.packageReads].sort()),
    writes: Object.freeze(state.writes),
  };
}
