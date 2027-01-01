import * as ts from "typescript";

const TYPESCRIPT_FILE = /\.(?:ts|tsx|mts|cts)$/iu;

/** Replaces text with the same number of characters, so positions stay true. */
type Replace = (start: number, end: number, replacement: string) => void;

// Without the `u` flag, an emoji counts as two characters, as positions do.
const blank = (text: string) => text.replace(/[^\r\n\u2028\u2029]/g, " ");

function isDeclared(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    ts
      .getModifiers(node)
      ?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword) === true
  );
}

/** Whether a statement or class member is gone once types are removed. */
function isTypeOnly(node: ts.Node): boolean {
  if (
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isIndexSignatureDeclaration(node)
  )
    return true;
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  )
    return node.body === undefined;
  return isDeclared(node);
}

function typeParameters(
  node: ts.Node,
): ts.NodeArray<ts.TypeParameterDeclaration> | undefined {
  return ts.isFunctionLike(node) || ts.isClassLike(node)
    ? node.typeParameters
    : undefined;
}

/** Removes the types of one node. True when nothing inside is left to read. */
function eraseTypes(
  node: ts.Node,
  parsed: ts.SourceFile,
  replace: Replace,
): boolean {
  const start = node.getStart(parsed);
  const text = parsed.text.slice(start, node.end);
  if (isTypeOnly(node)) {
    replace(start, node.end, blank(text));
    return true;
  }
  if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) {
    // Anything shorter is a plain name, which needs no help.
    if (text.length >= 3)
      replace(start, node.end, `any${blank(text.slice(3))}`);
    return true;
  }
  return false;
}

/**
 * Rewrites valid code that the structural parser is too old for, keeping every
 * position. Types have no code to inspect, so they can simply go.
 */
export function familiarSource(parsed: ts.SourceFile): string {
  const source = parsed.text;
  const parts: string[] = [];
  let offset = 0;
  const replace: Replace = (start, end, replacement) => {
    parts.push(source.slice(offset, start), replacement);
    offset = end;
  };
  const hasTypes = TYPESCRIPT_FILE.test(parsed.fileName);
  const visit = (node: ts.Node): void => {
    if (ts.isExportDeclaration(node)) {
      // It only names things, and the parser rejects some of the names.
      replace(node.getStart(parsed), node.end, blank(node.getText(parsed)));
      return;
    }
    if (hasTypes && eraseTypes(node, parsed, replace)) return;
    if (ts.isJsxText(node)) {
      const text = source.slice(node.pos, node.end);
      if (text.includes("&"))
        replace(node.pos, node.end, text.replace(/&/gu, " "));
      return;
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "using" &&
      node.getText(parsed) === "using"
    ) {
      // A resource declaration keyword is not an Identifier in the TS tree.
      // The spelling is only for parsing. Rules read the original source.
      replace(node.getStart(parsed), node.end, "z____");
      return;
    }
    const parameters = hasTypes ? typeParameters(node) : undefined;
    ts.forEachChild(node, visit, (children) => {
      if (children !== parameters) {
        children.forEach(visit);
        return;
      }
      const end = source.indexOf(">", children.end) + 1;
      replace(
        children.pos - 1,
        end,
        blank(source.slice(children.pos - 1, end)),
      );
    });
  };
  visit(parsed);
  parts.push(source.slice(offset));
  return parts.join("");
}
