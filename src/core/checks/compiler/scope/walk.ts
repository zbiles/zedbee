import { setImmediate as yieldTurn } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import type * as Typescript from "typescript";
import { isContainedPath as within } from "../../../../shared/repository-path.js";
import {
  resolveLibrary,
  resolveModule,
  type ProjectGraph,
} from "./resolution.js";
import {
  isPackageSpecifier,
  unknown,
  type WorkspaceIndependenceProof,
} from "./session.js";
import { resolveSnapshotMetadata } from "./snapshot.js";
import { dependencyResolutionContainingFile } from "../dependency-resolution-path.js";

/** A parsed file in the graph, with the references TypeScript found in it. */
interface VisitedSource {
  readonly path: string;
  readonly local: boolean;
  readonly pre: Typescript.PreProcessedFileInfo;
  readonly tree: Typescript.SourceFile;
}

function push(graph: ProjectGraph, path: string): void {
  if (!graph.seen.has(path)) graph.pending.push(path);
}

/** False when the library cannot be proven. */
function pushLibrary(graph: ProjectGraph, fileName: string): boolean {
  const file = resolveLibrary(graph, fileName);
  if (file === undefined) return false;
  if (file !== false) push(graph, file);
  return true;
}

/** Queues the libraries and ambient types the project loads without an import.
 * False when one of them cannot be proven. */
export async function pushAmbientInputs(
  graph: ProjectGraph,
  typeNames: readonly string[],
): Promise<boolean> {
  const { scope, options, prepared, hosts } = graph;
  const { context, charge, separateInstall, ts } = scope.session;
  if (!options.noLib)
    for (const name of options.lib ?? [ts.getDefaultLibFileName(options)])
      if (!pushLibrary(graph, name)) return false;
  for (const name of typeNames) {
    charge();
    const resolved = (
      await resolveSnapshotMetadata(scope, () =>
        ts.resolveTypeReferenceDirective(
          name,
          resolve(context.repositoryRoot, graph.configPath),
          prepared,
          hosts.host,
        ),
      )
    ).resolvedTypeReferenceDirective;
    if (!resolved?.resolvedFileName) {
      if (!separateInstall || !isPackageSpecifier(name)) return false;
    } else push(graph, resolved.resolvedFileName);
  }
  return true;
}

/** Nonliteral module loaders and shadowed require are not a closed graph. */
function hasOpenModuleLoader(
  ts: typeof Typescript,
  path: string,
  tree: Typescript.SourceFile,
): boolean {
  let unsafe = false;
  const visit = (node: Typescript.Node) => {
    if (
      !/\.d\.[cm]?ts$/iu.test(path) &&
      ts.isIdentifier(node) &&
      node.text === "require" &&
      !(
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node &&
        node.parent.arguments.length === 1 &&
        ts.isStringLiteralLike(node.parent.arguments[0]!)
      )
    )
      unsafe = true;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      (node.arguments.length !== 1 ||
        !ts.isStringLiteralLike(node.arguments[0]!))
    )
      unsafe = true;
    if (!unsafe) ts.forEachChild(node, visit);
  };
  visit(tree);
  return unsafe;
}

function isStyleSideEffect(
  ts: typeof Typescript,
  { local, pre, tree }: VisitedSource,
  specifier: string,
): boolean {
  return (
    local &&
    /^\.\.?\/.*\.css$/iu.test(specifier) &&
    pre.importedFiles.filter((candidate) => candidate.fileName === specifier)
      .length === 1 &&
    tree.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        statement.importClause === undefined &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === specifier,
    )
  );
}

async function pushImports(
  graph: ProjectGraph,
  source: VisitedSource,
): Promise<boolean> {
  const { ts } = graph.scope.session;
  for (const item of source.pre.importedFiles) {
    const resolved = await resolveModule(
      graph,
      item.fileName,
      source.path,
      isStyleSideEffect(ts, source, item.fileName),
    );
    if (!resolved) return false;
    for (const path of resolved) push(graph, path);
  }
  return true;
}

function pushReferencedFiles(
  graph: ProjectGraph,
  { path, local, pre }: VisitedSource,
): boolean {
  const { inventory, session } = graph.scope;
  const { captured, dependencies } = session;
  for (const item of pre.referencedFiles) {
    const target = resolve(dirname(path), item.fileName);
    if (
      local
        ? !inventory.has(target)
        : !captured(() => dependencies.packageFileExists(target))
    )
      return false;
    push(graph, target);
  }
  return true;
}

async function pushTypeReferences(
  graph: ProjectGraph,
  { path, local, pre }: VisitedSource,
): Promise<boolean> {
  const { scope, prepared, hosts } = graph;
  const { charge, context, separateInstall, ts } = scope.session;
  const installedPath = dependencyResolutionContainingFile(
    context.repositoryRoot,
    scope.inspection.snapshotRoot,
    path,
  );
  for (const item of pre.typeReferenceDirectives) {
    for (const mode of [
      ts.ModuleKind.ESNext,
      ts.ModuleKind.CommonJS,
    ] as const) {
      charge();
      const resolveFrom = (from: string) =>
        ts.resolveTypeReferenceDirective(
          item.fileName,
          from,
          prepared,
          hosts.host,
          undefined,
          undefined,
          mode,
        ).resolvedTypeReferenceDirective;
      // A snapshot has no `node_modules`, so packages are looked up from the
      // project, as the compiler host does.
      const found = await resolveSnapshotMetadata(
        scope,
        () =>
          resolveFrom(path) ?? (local ? resolveFrom(installedPath) : undefined),
      );
      if (!found?.resolvedFileName) {
        if (!separateInstall || !isPackageSpecifier(item.fileName))
          return false;
      } else push(graph, found.resolvedFileName);
    }
  }
  return true;
}

function pushLibraryReferences(
  graph: ProjectGraph,
  { pre }: VisitedSource,
): boolean {
  for (const reference of pre.libReferenceDirectives) {
    const name = reference.fileName.toLowerCase();
    if (!/^[a-z0-9.]+$/u.test(name)) return false;
    if (!pushLibrary(graph, `lib.${name}.d.ts`)) return false;
  }
  return true;
}

async function pushJsxRuntime(
  graph: ProjectGraph,
  { path, local }: VisitedSource,
): Promise<boolean> {
  const { options, scope } = graph;
  const { ts } = scope.session;
  if (
    local &&
    (options.jsx === ts.JsxEmit.ReactJSX ||
      options.jsx === ts.JsxEmit.ReactJSXDev)
  ) {
    const runtime = await resolveModule(
      graph,
      `${options.jsxImportSource ?? "react"}/${options.jsx === ts.JsxEmit.ReactJSXDev ? "jsx-dev-runtime" : "jsx-runtime"}`,
      path,
    );
    if (!runtime) return false;
    for (const path of runtime) push(graph, path);
  }
  return true;
}

/** Checks one file and queues everything it references. Returns a proof result
 * only when the file prevents independence. */
async function visitSource(
  graph: ProjectGraph,
  path: string,
): Promise<WorkspaceIndependenceProof | undefined> {
  const { scope, hosts, allowed } = graph;
  const { captured, charge, dependencies, librarySeen, separateInstall, ts } =
    scope.session;
  const local = scope.inventory.has(path);
  if (scope.localJsonInputs.has(path)) return undefined;
  if (within(hosts.libraryRoot, path)) {
    if (librarySeen.has(path)) return undefined;
    librarySeen.add(path);
  }
  if (local && !allowed.has(path))
    return { independent: false, reason: "dependency" };
  if (!local && !/\.d\.[cm]?ts$/iu.test(path)) return unknown;
  const text = local
    ? scope.texts.get(path)
    : captured(() => dependencies.readCapturedFile(path));
  if (text === undefined) return unknown;
  if (local && !separateInstall && /\.[cm]?jsx?$/iu.test(path)) return unknown;
  if (local && /@jsx(?:ImportSource|Runtime|Frag)?\b/iu.test(text))
    return unknown;
  const pre = ts.preProcessFile(text, true, true);
  charge(
    pre.importedFiles.length * 2 +
      pre.referencedFiles.length +
      pre.typeReferenceDirectives.length +
      pre.libReferenceDirectives.length,
  );
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (hasOpenModuleLoader(ts, path, tree)) return unknown;
  const source: VisitedSource = { path, local, pre, tree };
  const closed =
    (await pushImports(graph, source)) &&
    pushReferencedFiles(graph, source) &&
    (await pushTypeReferences(graph, source)) &&
    pushLibraryReferences(graph, source) &&
    (await pushJsxRuntime(graph, source));
  return closed ? undefined : unknown;
}

/** Visits every pending file once. Returns a proof result only when some file
 * prevents independence. */
export async function walkProjectGraph(
  graph: ProjectGraph,
): Promise<WorkspaceIndependenceProof | undefined> {
  const { pending, seen } = graph;
  const { signal } = graph.scope.session.context;
  while (pending.length) {
    signal?.throwIfAborted();
    const path = resolve(pending.pop()!);
    if (seen.has(path)) continue;
    seen.add(path);
    if (seen.size % 16 === 0)
      await yieldTurn(undefined, signal === undefined ? undefined : { signal });
    const failure = await visitSource(graph, path);
    if (failure !== undefined) return failure;
  }
  return undefined;
}
