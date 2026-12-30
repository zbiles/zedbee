import type * as Typescript from "typescript";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";

const CUSTOM_CONFIG_KEYS: readonly string[] = [
  "root",
  "rollupOptions",
  "rolldownOptions",
  "lib",
];

function supportedViteExport(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
  expression: Typescript.Expression,
): boolean {
  if (ts.isParenthesizedExpression(expression))
    return supportedViteExport(ts, ast, expression.expression);
  if (ts.isObjectLiteralExpression(expression)) return true;
  if (
    !ts.isCallExpression(expression) ||
    expression.expression.getText(ast) !== "defineConfig" ||
    expression.arguments.length !== 1
  )
    return false;
  const value = expression.arguments[0]!;
  if (ts.isArrowFunction(value) && !ts.isBlock(value.body))
    return supportedViteExport(ts, ast, value.body);
  return supportedViteExport(ts, ast, value);
}

function exportedPath(
  ts: typeof Typescript,
  node: Typescript.Expression,
): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const owner = exportedPath(ts, node.expression);
    return owner === undefined ? undefined : `${owner}.${node.name.text}`;
  }
  if (!ts.isElementAccessExpression(node)) return undefined;
  const owner = exportedPath(ts, node.expression);
  if (owner === undefined) return undefined;
  const key = ts.isStringLiteral(node.argumentExpression)
    ? node.argumentExpression.text
    : "[computed]";
  return `${owner}.${key}`;
}

function marksCustomKey(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
  node: Typescript.Node,
): boolean {
  return (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    CUSTOM_CONFIG_KEYS.includes(
      ts.isComputedPropertyName(node.name) &&
        ts.isStringLiteral(node.name.expression)
        ? node.name.expression.text
        : node.name.getText(ast).replace(/['"]/gu, ""),
    )
  );
}

function marksOpaqueBuild(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
  node: Typescript.Node,
): boolean {
  return (
    (ts.isShorthandPropertyAssignment(node) && node.name.text === "build") ||
    (ts.isPropertyAssignment(node) &&
      node.name.getText(ast).replace(/['"]/gu, "") === "build" &&
      !ts.isObjectLiteralExpression(node.initializer))
  );
}

function marksOpaqueExport(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
  node: Typescript.Node,
): boolean {
  // Spreads/re-exports and opaque exports can hide custom roots or build
  // inputs. Refuse inference without evaluating the configuration.
  if (
    ts.isSpreadAssignment(node) ||
    (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
  )
    return true;
  return (
    ts.isExportAssignment(node) &&
    !supportedViteExport(ts, ast, node.expression)
  );
}

function marksOpaqueAssignment(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
  node: Typescript.Node,
): boolean {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
    node.operatorToken.kind > ts.SyntaxKind.LastAssignment
  )
    return false;
  const path = exportedPath(ts, node.left);
  if (path === "module.exports" || path === "exports.default")
    return (
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !supportedViteExport(ts, ast, node.right)
    );
  return (
    path !== undefined &&
    (path.startsWith("module.exports.") || path.startsWith("exports."))
  );
}

/** True when a Vite config may set a custom root or build input. */
function isCustomViteConfig(
  ts: typeof Typescript,
  ast: Typescript.SourceFile,
): boolean {
  let custom = false;
  const visit = (node: Typescript.Node): void => {
    if (
      marksCustomKey(ts, ast, node) ||
      marksOpaqueBuild(ts, ast, node) ||
      marksOpaqueExport(ts, ast, node) ||
      marksOpaqueAssignment(ts, ast, node)
    )
      custom = true;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return custom;
}

/** Inspects the configuration as syntax only; it is never evaluated. */
export async function viteConfigIsCustom(
  registry: SnapshotRegistry,
  path: string,
): Promise<boolean> {
  const text = await readContainedFile(registry, path);
  const ts = await import("typescript");
  const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  return isCustomViteConfig(ts, ast);
}
