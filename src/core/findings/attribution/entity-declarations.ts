import * as ts from "typescript";
import { canonicalText } from "../../../shared/canonical-text.js";
import type { ChangedEntity } from "../types.js";
import { sourceEntityName } from "./source-identity.js";

export interface EntityDeclaration {
  readonly kind: ChangedEntity["kind"];
  readonly name: string;
  readonly node: ts.Node;
  readonly identityQualifiers?: readonly LexicalOwner[];
}

export interface LexicalOwner {
  readonly kind: string;
  readonly name: string;
}

export interface ClassExpressionScope {
  nextOrdinal: number;
}

function declarationName(
  name: ts.PropertyName | ts.BindingName | undefined,
): string | undefined {
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
    return sourceEntityName(canonicalText(name.text, "syntax entity name"));
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    return sourceEntityName(canonicalText(name.text, "syntax entity name"));
  return undefined;
}

function memberName(name: ts.PropertyName): string | undefined {
  const declared = declarationName(name);
  if (declared !== undefined) return declared;
  if (!ts.isComputedPropertyName(name)) return undefined;
  const expression = name.expression;
  if (
    !ts.isPropertyAccessExpression(expression) ||
    !ts.isIdentifier(expression.expression) ||
    expression.expression.text !== "Symbol"
  ) {
    return undefined;
  }
  return sourceEntityName(
    canonicalText(`Symbol.${expression.name.text}`, "syntax entity name"),
  );
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false)
  );
}

function hasDefaultModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.DefaultKeyword);
}

function hasStaticModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.StaticKeyword);
}

function memberDeclaration(
  node:
    | ts.MethodDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration,
  role: "method" | "get" | "set",
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  if (node.body === undefined) return undefined;
  const name = memberName(node.name);
  return name === undefined
    ? undefined
    : {
        kind: "method",
        name,
        node,
        identityQualifiers: [
          ...(ts.isObjectLiteralExpression(node.parent)
            ? [
                {
                  kind: "object-scope",
                  name: `object@${syntaxPath.slice(0, -1).join(".")}`,
                },
              ]
            : []),
          {
            kind: "member-scope",
            name: hasStaticModifier(node) ? "static" : "instance",
          },
          { kind: "member-role", name: role },
        ],
      };
}

function constructorDeclaration(
  node: ts.ConstructorDeclaration,
): EntityDeclaration | undefined {
  if (node.body === undefined) return undefined;
  return {
    kind: "method",
    name: "constructor",
    node,
    identityQualifiers: [
      { kind: "member-scope", name: "instance" },
      { kind: "member-role", name: "constructor" },
    ],
  };
}

function propertyCodeUnitDeclaration(
  node: ts.PropertyDeclaration | ts.PropertyAssignment,
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  if (
    node.initializer === undefined ||
    (ts.isPropertyAssignment(node) &&
      !ts.isArrowFunction(node.initializer) &&
      !ts.isFunctionExpression(node.initializer))
  ) {
    return undefined;
  }
  const name = memberName(node.name);
  return name === undefined
    ? undefined
    : {
        kind: "function",
        name,
        node,
        identityQualifiers: [
          ...(ts.isPropertyAssignment(node)
            ? [
                {
                  kind: "object-scope",
                  name: `object@${syntaxPath.slice(0, -1).join(".")}`,
                },
                { kind: "member-role", name: "property" },
              ]
            : [
                { kind: "field-scope", name: `field@${syntaxPath.join(".")}` },
                {
                  kind: "member-scope",
                  name: hasStaticModifier(node) ? "static" : "instance",
                },
                { kind: "member-role", name: "field" },
              ]),
        ],
      };
}

function isClaimedFunctionExpression(node: ts.Node): boolean {
  const parent = node.parent;
  if (
    (ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
    parent.initializer === node
  ) {
    return memberName(parent.name) !== undefined;
  }
  return (
    (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
    (ts.isExportAssignment(parent) && parent.expression === node)
  );
}

function structuralFunctionDeclaration(
  node: ts.ArrowFunction | ts.FunctionExpression,
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  if (isClaimedFunctionExpression(node)) return undefined;
  const declared = ts.isFunctionExpression(node)
    ? declarationName(node.name)
    : undefined;
  const name = canonicalText(
    `${declared ?? "anonymous"}@${syntaxPath.join(".")}`,
    "syntax entity name",
  );
  return { kind: "function", name, node };
}

function named(
  kind: ChangedEntity["kind"],
  name: string | undefined,
  node: ts.Node,
): EntityDeclaration | undefined {
  return name === undefined ? undefined : { kind, name, node };
}

function namedOrDefault(
  node: ts.FunctionDeclaration | ts.ClassDeclaration,
): string | undefined {
  return (
    declarationName(node.name) ??
    (hasDefaultModifier(node) ? "default" : undefined)
  );
}

function isFunctionValue(node: ts.Node | undefined): boolean {
  return (
    node !== undefined &&
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
  );
}

/** Declarations whose entity does not depend on their syntax path. */
function standaloneDeclaration(node: ts.Node): EntityDeclaration | undefined {
  if (ts.isFunctionDeclaration(node))
    return node.body === undefined
      ? undefined
      : named("function", namedOrDefault(node), node);
  if (ts.isClassDeclaration(node))
    return named("class", namedOrDefault(node), node);
  if (ts.isVariableDeclaration(node) && isFunctionValue(node.initializer))
    return named("function", declarationName(node.name), node);
  if (ts.isExportAssignment(node) && isFunctionValue(node.expression))
    return { kind: "function", name: "default", node };
  return undefined;
}

/** Members and inline functions, which are qualified by their syntax path. */
function positionalDeclaration(
  node: ts.Node,
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  if (ts.isMethodDeclaration(node))
    return memberDeclaration(node, "method", syntaxPath);
  if (ts.isGetAccessorDeclaration(node))
    return memberDeclaration(node, "get", syntaxPath);
  if (ts.isSetAccessorDeclaration(node))
    return memberDeclaration(node, "set", syntaxPath);
  if (ts.isConstructorDeclaration(node)) return constructorDeclaration(node);
  if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node))
    return propertyCodeUnitDeclaration(node, syntaxPath);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
    return structuralFunctionDeclaration(node, syntaxPath);
  return undefined;
}

// The two groups test disjoint node kinds, so at most one of them can match.
export function entityDeclaration(
  node: ts.Node,
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  return standaloneDeclaration(node) ?? positionalDeclaration(node, syntaxPath);
}

/** True when a variable names this class expression, ignoring any wrappers. */
function isDirectlyBoundClass(node: ts.ClassExpression): boolean {
  let expression: ts.Node = node;
  while (
    ts.isParenthesizedExpression(expression.parent) ||
    ts.isAsExpression(expression.parent) ||
    ts.isTypeAssertionExpression(expression.parent) ||
    ts.isSatisfiesExpression(expression.parent) ||
    ts.isNonNullExpression(expression.parent)
  ) {
    expression = expression.parent;
  }
  const parent = expression.parent;
  return (
    ts.isVariableDeclaration(parent) &&
    parent.initializer === expression &&
    declarationName(parent.name) !== undefined
  );
}

export function structuralOwner(
  node: ts.Node,
  classScope: ClassExpressionScope,
): LexicalOwner | undefined {
  // Separate inline classes can share names and members in the same scope.
  if (ts.isClassExpression(node)) {
    // A direct binding already owns this class independently of its position.
    if (isDirectlyBoundClass(node)) return undefined;
    const ordinal = classScope.nextOrdinal;
    classScope.nextOrdinal += 1;
    return { kind: "class-scope", name: `class@${ordinal}` };
  }
  if (ts.isVariableDeclaration(node)) {
    const name = declarationName(node.name);
    return name === undefined ? undefined : { kind: "variable", name };
  }
  return undefined;
}
