import ts from "typescript";

export interface ImportComment {
  readonly type: "Block" | "Line";
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

export type CommentImports = (
  comments: readonly ImportComment[],
  firstStatementStart: number,
  addImport: (specifier: string) => void,
) => void;

function declarationSpecifier(node: ts.Node): string | undefined {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteralLike(node.moduleSpecifier)
  ) {
    return node.moduleSpecifier.text;
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    node.moduleReference.expression !== undefined &&
    ts.isStringLiteralLike(node.moduleReference.expression)
  ) {
    return node.moduleReference.expression.text;
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteralLike(node.argument.literal)
  ) {
    return node.argument.literal.text;
  }
  return undefined;
}

/** `require.resolve(...)` or `import.meta.resolve(...)`. */
function isResolveCall(expression: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    ((ts.isIdentifier(expression.expression) &&
      expression.expression.text === "require") ||
      (ts.isMetaProperty(expression.expression) &&
        expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword)) &&
    expression.name.text === "resolve"
  );
}

function loaderCallSpecifier(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const first = node.arguments[0];
  if (first === undefined || !ts.isStringLiteralLike(first)) return undefined;
  if (
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1) ||
    isResolveCall(node.expression)
  ) {
    return first.text;
  }
  return undefined;
}

function registerCallSpecifier(
  node: ts.Node,
  hasNodeModuleImport: boolean,
): string | undefined {
  if (!hasNodeModuleImport || !ts.isCallExpression(node)) return undefined;
  const first = node.arguments[0];
  const base = node.arguments[1];
  if (first === undefined || !ts.isStringLiteralLike(first)) return undefined;
  const callee = node.expression;
  const isRegister =
    (ts.isIdentifier(callee) && callee.text === "register") ||
    (ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "module" &&
      callee.name.text === "register");
  if (!isRegister) return undefined;
  if (
    !first.text.startsWith(".") ||
    (base !== undefined &&
      ts.isPropertyAccessExpression(base) &&
      ts.isMetaProperty(base.expression) &&
      base.name.text === "url")
  ) {
    return first.text;
  }
  return undefined;
}

function staticModuleSpecifier(
  node: ts.Node,
  hasNodeModuleImport: boolean,
): string | undefined {
  return (
    declarationSpecifier(node) ??
    loaderCallSpecifier(node) ??
    registerCallSpecifier(node, hasNodeModuleImport)
  );
}

/** Static spellings shared by prevalidation and managed resolver configuration. */

export function sourceModuleSpecifiers(
  sourcePath: string,
  source: string,
  collectCommentImports?: CommentImports,
): readonly string[] {
  const file = ts.createSourceFile(
    sourcePath,
    source,
    ts.ScriptTarget.Latest,
    false,
    sourcePath.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hasNodeModuleImport = file.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      ["node:module", "module"].includes(statement.moduleSpecifier.text),
  );
  const specifiers = new Set<string>();
  const comments = new Map<number, ImportComment>();
  const visit = (node: ts.Node): void => {
    if (collectCommentImports !== undefined) {
      for (const comment of [
        ...(ts.getLeadingCommentRanges(source, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(source, node.end) ?? []),
      ]) {
        const block = comment.kind === ts.SyntaxKind.MultiLineCommentTrivia;
        comments.set(comment.pos, {
          type: block ? "Block" : "Line",
          start: comment.pos,
          end: comment.end,
          value: source.slice(comment.pos + 2, comment.end - (block ? 2 : 0)),
        });
      }
    }
    const specifier = staticModuleSpecifier(node, hasNodeModuleImport);
    if (specifier !== undefined) specifiers.add(specifier);
    ts.forEachChild(node, visit);
  };
  visit(file);
  collectCommentImports?.(
    [...comments.values()],
    file.statements[0]?.getStart(file) ?? source.length,
    (specifier) => specifiers.add(specifier),
  );
  return [...specifiers];
}
