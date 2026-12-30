import { dirname, resolve } from "node:path";
import type * as Typescript from "typescript";
import { isContainedPath as within } from "../../shared/repository-path.js";
import type { ScopeProject } from "./compiler-scope-inputs.js";
import type { ProjectGraph } from "./compiler-scope-resolution.js";
import {
  unknown,
  type ProofSession,
  type WorkspaceIndependenceProof,
} from "./compiler-scope-session.js";
import type { SnapshotScope } from "./compiler-scope-snapshot.js";
import { pushAmbientInputs, walkProjectGraph } from "./compiler-scope-walk.js";

/** A module with no references, ambient declarations or calls of any kind. */
function isClosedSource(
  ts: typeof Typescript,
  sourcePath: string,
  text: string,
): boolean {
  const pre = ts.preProcessFile(text, true, true);
  if (
    pre.importedFiles.length ||
    pre.referencedFiles.length ||
    pre.typeReferenceDirectives.length ||
    pre.libReferenceDirectives.length ||
    /\.d\.[cm]?ts$/iu.test(sourcePath)
  )
    return false;
  const tree = ts.createSourceFile(
    sourcePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  if (!ts.isExternalModule(tree)) return false;
  let unsafe = false;
  const visit = (node: Typescript.Node) => {
    if (ts.isModuleDeclaration(node) || ts.isCallExpression(node))
      unsafe = true;
    if (!unsafe) ts.forEachChild(node, visit);
  };
  visit(tree);
  return !unsafe;
}

/** Conditional NodeNext/CJS resolution requires usage-specific mode. Keep
 * broad coverage until that variant has an explicit proof implementation. */
function resolutionModeSupported(
  scope: SnapshotScope,
  project: ScopeProject,
  options: Typescript.CompilerOptions,
): boolean {
  const { ts } = scope.session;
  if (
    options.moduleResolution === ts.ModuleResolutionKind.Bundler ||
    options.moduleResolution === ts.ModuleResolutionKind.Node10
  )
    return true;
  if (JSON.stringify(options.types) !== "[]") return false;
  // Static source closure still needs the normal library witnesses.
  return project.sourcePaths.every((sourcePath) =>
    isClosedSource(
      ts,
      sourcePath,
      scope.texts.get(resolve(scope.inspection.snapshotRoot, sourcePath))!,
    ),
  );
}

function hasUnsupportedOptions(options: Typescript.CompilerOptions): boolean {
  return Boolean(
    options.plugins !== undefined ||
    options.moduleSuffixes ||
    options.rootDirs ||
    options.noResolve ||
    options.typeRoots ||
    options.allowJs ||
    options.importHelpers,
  );
}

function installedTypeRoots(
  { context }: ProofSession,
  configPath: string,
): string[] {
  const typeRoots: string[] = [];
  let directory = resolve(context.repositoryRoot, dirname(configPath));
  while (within(context.repositoryRoot, directory)) {
    typeRoots.push(resolve(directory, "node_modules/@types"));
    if (directory === resolve(context.repositoryRoot)) break;
    directory = dirname(directory);
  }
  return typeRoots;
}

function installedTypeNames(
  { captured, dependencies }: ProofSession,
  typeRoots: readonly string[],
): string[] {
  return [
    ...new Set(
      typeRoots.flatMap((root) =>
        captured(() => dependencies.directoryEntries(root))
          .filter((e) => e.type === "directory" && !e.name.startsWith("."))
          .map((e) => e.name),
      ),
    ),
  ];
}

/** Follows everything one project compiles. Returns a proof result only when
 * the project prevents independence. */
export async function proveProjectGraph(
  shared: Pick<
    ProjectGraph,
    "scope" | "hosts" | "allowed" | "selectPathMapping"
  >,
  project: ScopeProject,
): Promise<WorkspaceIndependenceProof | undefined> {
  const { scope } = shared;
  const { session, inspection } = scope;
  const { ts } = session;
  const options: Typescript.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    ...project.options,
  };
  if (!resolutionModeSupported(scope, project, options)) return unknown;
  if (hasUnsupportedOptions(options)) return unknown;
  const typeRoots = installedTypeRoots(session, project.configPath);
  const typeNames = options.types ?? installedTypeNames(session, typeRoots);
  const graph: ProjectGraph = {
    ...shared,
    configPath: project.configPath,
    options,
    prepared: { ...options, typeRoots },
    pending: project.sourcePaths.map((path) =>
      resolve(inspection.snapshotRoot, path),
    ),
    seen: new Set(),
  };
  if (!(await pushAmbientInputs(graph, typeNames))) return unknown;
  return walkProjectGraph(graph);
}
