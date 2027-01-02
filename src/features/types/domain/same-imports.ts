import * as ts from "typescript";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  isOrdinaryCompilerPath,
  TYPESCRIPT_SOURCE,
} from "../../../core/checks/compiler/paths.js";
import { RepositoryInspectionError } from "../../../core/files/inspection-error.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { capturedSourceRegistry } from "../../../core/files/source-capture.js";

/** The literal that names another module, if this node has one. */
function moduleName(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node)) return node.argument;
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  )
    return node.arguments[0];
  return undefined;
}

/** The modules a file names, in order, or undefined if more can matter. */
function importsOf(path: string, text: string): string | undefined {
  // These can change how an import resolves, or add one that is not written.
  if (/@jsx|resolution-mode|<reference/u.test(text)) return undefined;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  // Its declarations can matter to files that never import it.
  if (!ts.isExternalModule(source)) return undefined;
  const names: string[] = [];
  let global = false;
  const visit = (node: ts.Node): void => {
    if (ts.isModuleDeclaration(node) || ts.isNamespaceExportDeclaration(node))
      global = true;
    const name = moduleName(node);
    if (name !== undefined) names.push(name.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return global ? undefined : JSON.stringify(names);
}

async function importsInSnapshot(
  snapshotRoot: string,
  paths: readonly string[],
): Promise<readonly (string | undefined)[]> {
  const registry =
    capturedSourceRegistry(snapshotRoot, paths) ??
    (await captureSnapshotRegistry(snapshotRoot, paths));
  return Promise.all(
    paths.map(async (path) => {
      try {
        return importsOf(path, await readContainedFile(registry, path));
      } catch (error) {
        // Loading the project says what is wrong with the file.
        if (error instanceof RepositoryInspectionError) return undefined;
        throw error;
      }
    }),
  );
}

/**
 * Whether every changed file was only edited, and still imports the same
 * modules. The old project then has the same files and the same imports as the
 * new one, so it has nothing to add about which files a change can affect.
 */
export async function keepsSameImports({
  changeSet,
  baselineInspection,
  targetInspection,
}: CheckRunContext): Promise<boolean> {
  const changes = [...changeSet.files.values()].filter(
    ({ path, status }) =>
      status !== "modified" || !isOrdinaryCompilerPath(path),
  );
  if (
    changes.some(
      ({ path, status }) =>
        status !== "modified" || !TYPESCRIPT_SOURCE.test(path),
    )
  )
    return false;
  const paths = changes.map(({ path }) => path);
  const before = await importsInSnapshot(
    baselineInspection.snapshotRoot,
    paths,
  );
  const after = await importsInSnapshot(targetInspection.snapshotRoot, paths);
  return before.every(
    (imports, at) => imports !== undefined && imports === after[at],
  );
}
