import { extname } from "node:path";
import * as ts from "typescript";
import { analysisKey, analysisStore } from "../analysis-reuse.js";
import { canonicalText } from "../../shared/canonical-text.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { ChangedEntity } from "../types.js";
import type { LineRange } from "../../git/change-set.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { entityIdentityPrefix, sourceEntityName } from "./source-identity.js";

const SUPPORTED_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
]);

interface EntityDeclaration {
  readonly kind: ChangedEntity["kind"];
  readonly name: string;
  readonly node: ts.Node;
  readonly identityQualifiers?: readonly LexicalOwner[];
}

interface LexicalOwner {
  readonly kind: string;
  readonly name: string;
}

interface ClassExpressionScope {
  nextOrdinal: number;
}

export interface MetricEntitySpan {
  readonly entity: ChangedEntity;
  readonly startOffset: number;
  readonly endOffset: number;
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
function entityDeclaration(
  node: ts.Node,
  syntaxPath: readonly number[],
): EntityDeclaration | undefined {
  return standaloneDeclaration(node) ?? positionalDeclaration(node, syntaxPath);
}

function structuralOwner(
  node: ts.Node,
  classScope: ClassExpressionScope,
): LexicalOwner | undefined {
  // Separate inline classes can share names and members in the same scope.
  if (ts.isClassExpression(node)) {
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
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === expression &&
      declarationName(parent.name) !== undefined
    ) {
      // A direct binding already owns this class independently of its position.
      return undefined;
    }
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

function entityIdentity(
  declaration: EntityDeclaration,
  file: string,
  owners: readonly LexicalOwner[],
): string {
  if (owners.length === 0 && declaration.identityQualifiers === undefined) {
    return entityIdentityPrefix(declaration.kind, file) + declaration.name;
  }
  const qualified = [
    ...owners,
    ...(declaration.identityQualifiers ?? []),
    declaration,
  ]
    .map(({ kind, name }) => `${kind}=${encodeURIComponent(name)}`)
    .join("/");
  return entityIdentityPrefix(declaration.kind, file) + qualified;
}

function normalizedRanges(
  ranges: readonly LineRange[],
  lineCount: number,
): readonly LineRange[] {
  if (!Array.isArray(ranges))
    throw new TypeError("Expected line ranges to be an array");
  const snapshots = ranges.map((candidate) => {
    if (typeof candidate !== "object" || candidate === null) {
      throw new TypeError("Expected each line range to be an object");
    }
    const input = candidate as Record<string, unknown>;
    const start = input.start;
    const end = input.end;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 1 ||
      end < start ||
      end > lineCount
    ) {
      throw new TypeError(
        "Expected a valid staged line range within the source file",
      );
    }
    return Object.freeze({ start, end });
  });
  return Object.freeze(snapshots);
}

function intersects(
  startLine: number,
  endLine: number,
  ranges: readonly LineRange[],
): boolean {
  return ranges.some(
    (range) => startLine <= range.end && endLine >= range.start,
  );
}

/** Qualifies each repeated identity with its occurrence ordinal, in visit order. */
function qualifyRepeatedIdentities(
  entities: ChangedEntity[],
  spans: MetricEntitySpan[],
): void {
  const byIdentity = new Map<string, number>();
  const replacements = new Map<ChangedEntity, ChangedEntity>();
  for (const entity of entities) {
    const ordinal = (byIdentity.get(entity.identity) ?? 0) + 1;
    byIdentity.set(entity.identity, ordinal);
    if (ordinal === 1) continue;
    const prefix = entityIdentityPrefix(entity.kind, entity.file);
    const payload = entity.identity.slice(prefix.length);
    const qualified =
      payload === entity.name
        ? `${entity.kind}=${encodeURIComponent(entity.name)}`
        : payload;
    const identity = `${prefix}occurrence=${ordinal}/${qualified}`;
    replacements.set(entity, Object.freeze({ ...entity, identity }));
  }
  for (const [index, entity] of entities.entries()) {
    entities[index] = replacements.get(entity) ?? entity;
  }
  for (const [index, span] of spans.entries()) {
    const entity = replacements.get(span.entity);
    if (entity !== undefined) spans[index] = Object.freeze({ ...span, entity });
  }
}

interface ValidatedEntities {
  readonly entities: readonly ChangedEntity[];
  readonly spans: readonly MetricEntitySpan[];
  readonly lineCount: number;
}

const validatedEntities = Symbol("validated canonical syntax entities");

function collectValidatedEntities(
  sourceText: string,
  file: string,
): ValidatedEntities {
  if (typeof sourceText !== "string")
    throw new TypeError("Expected source text to be a string");
  const normalizedFile = normalizeRepositoryRelativePath(file);
  const store = analysisStore<ValidatedEntities>(validatedEntities);
  const key =
    store === undefined ? undefined : analysisKey([normalizedFile, sourceText]);
  const retained = key === undefined ? undefined : store!.get(key);
  if (retained !== undefined) return retained;
  const extension = extname(normalizedFile);
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    throw new TypeError("Expected a JavaScript or TypeScript source path");
  }

  const diagnostics = ts.transpileModule(sourceText, {
    fileName: normalizedFile,
    reportDiagnostics: true,
    compilerOptions: {
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.Latest,
    },
  });
  if (
    diagnostics.diagnostics?.some(
      ({ category }) => category === ts.DiagnosticCategory.Error,
    )
  ) {
    throw new SyntaxError(
      `Unable to parse staged source file: ${normalizedFile}`,
    );
  }

  const parsedSourceFile = ts.createSourceFile(
    normalizedFile,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const entities: ChangedEntity[] = [];
  const spans: MetricEntitySpan[] = [];
  const lineCount = parsedSourceFile.getLineStarts().length;

  function visit(
    node: ts.Node,
    owners: readonly LexicalOwner[],
    syntaxPath: readonly number[],
    classScope: ClassExpressionScope,
  ): void {
    const declaration = entityDeclaration(node, syntaxPath);
    if (declaration !== undefined) {
      const startLine =
        parsedSourceFile.getLineAndCharacterOfPosition(
          declaration.node.getStart(parsedSourceFile),
        ).line + 1;
      const endLine =
        parsedSourceFile.getLineAndCharacterOfPosition(
          declaration.node.getEnd(),
        ).line + 1;
      const entity = Object.freeze({
        kind: declaration.kind,
        name: declaration.name,
        file: normalizedFile,
        startLine,
        endLine,
        identity: entityIdentity(declaration, normalizedFile, owners),
      });
      entities.push(entity);
      if (declaration.kind !== "class") {
        const parent = declaration.node.parent;
        // ESLint may report a property function at its key, before its body.
        const startOffset =
          ts.isPropertyAssignment(parent) &&
          parent.initializer === declaration.node
            ? parent.getStart(parsedSourceFile)
            : declaration.node.getStart(parsedSourceFile);
        spans.push(
          Object.freeze({
            entity,
            startOffset,
            endOffset: declaration.node.getEnd(),
          }),
        );
      }
    }
    const owner = declaration ?? structuralOwner(node, classScope);
    const childOwners =
      owner === undefined
        ? owners
        : [
            ...owners,
            ...(declaration?.identityQualifiers ?? []),
            { kind: owner.kind, name: owner.name },
          ];
    const childClassScope =
      owner === undefined ? classScope : { nextOrdinal: 0 };
    let childIndex = 0;
    node.forEachChild((child) => {
      visit(child, childOwners, [...syntaxPath, childIndex], childClassScope);
      childIndex += 1;
    });
  }
  visit(parsedSourceFile, [], [], { nextOrdinal: 0 });

  qualifyRepeatedIdentities(entities, spans);

  entities.sort(
    (left, right) =>
      compareCodeUnits(left.file, right.file) ||
      left.startLine - right.startLine ||
      left.endLine - right.endLine ||
      compareCodeUnits(left.kind, right.kind) ||
      compareCodeUnits(left.name, right.name) ||
      compareCodeUnits(left.identity, right.identity),
  );
  const result = Object.freeze({
    entities: Object.freeze(entities),
    spans: Object.freeze(spans),
    lineCount,
  });
  if (key !== undefined)
    store!.set(key, result, sourceText.length * 4 + entities.length * 1024);
  return result;
}

export function collectChangedEntities(
  sourceText: string,
  file: string,
  ranges: readonly LineRange[],
): readonly ChangedEntity[] {
  const validated = collectValidatedEntities(sourceText, file);
  const snapshots = normalizedRanges(ranges, validated.lineCount);
  return Object.freeze(
    validated.entities.filter(({ startLine, endLine }) =>
      intersects(startLine, endLine, snapshots),
    ),
  );
}

/** Canonical syntax entities with offsets for inspector-owned metric adapters. */
export function collectMetricEntitySpans(
  sourceText: string,
  file: string,
): readonly MetricEntitySpan[] {
  return collectValidatedEntities(sourceText, file).spans;
}
