import { lineAt, lineStarts } from "../../../shared/line-starts.js";
import { extname } from "node:path";
import * as ts from "typescript";
import { analysisKey, analysisStore } from "../analysis-reuse.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { ChangedEntity } from "../types.js";
import type { LineRange } from "../../git/change-set.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import {
  entityDeclaration,
  structuralOwner,
  type ClassExpressionScope,
  type EntityDeclaration,
  type LexicalOwner,
} from "./entity-declarations.js";
import { entityIdentityPrefix } from "./source-identity.js";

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

export interface MetricEntitySpan {
  readonly entity: ChangedEntity;
  readonly startOffset: number;
  readonly endOffset: number;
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

const PARSE_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  allowNonTsExtensions: true,
  isolatedModules: true,
  jsx: ts.JsxEmit.Preserve,
  noLib: true,
  noResolve: true,
  target: ts.ScriptTarget.Latest,
};

/**
 * Parses a file once. It goes through a program because only a program reports
 * TypeScript syntax in a JavaScript file.
 */
function parseSource(sourceText: string, file: string): ts.SourceFile {
  const program = ts.createProgram([file], PARSE_OPTIONS, {
    getSourceFile: (name, languageVersion) =>
      name === file
        ? ts.createSourceFile(name, sourceText, languageVersion, true)
        : undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    fileExists: (name) => name === file,
    readFile: () => undefined,
    writeFile: () => undefined,
  });
  const source = program.getSourceFile(file);
  if (
    source === undefined ||
    program
      .getSyntacticDiagnostics(source)
      .some(({ category }) => category === ts.DiagnosticCategory.Error)
  )
    throw new SyntaxError(`Unable to parse source file: ${file}`);
  return source;
}

/** Collects every entity of one source file, in visit order. */
class EntityCollector {
  readonly entities: ChangedEntity[] = [];
  readonly spans: MetricEntitySpan[] = [];

  constructor(
    private readonly source: ts.SourceFile,
    private readonly file: string,
    private readonly starts: readonly number[],
  ) {}

  visit(
    node: ts.Node,
    owners: readonly LexicalOwner[],
    syntaxPath: readonly number[],
    classScope: ClassExpressionScope,
  ): void {
    const declaration = entityDeclaration(node, syntaxPath);
    if (declaration !== undefined) this.add(declaration, owners);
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
      this.visit(
        child,
        childOwners,
        [...syntaxPath, childIndex],
        childClassScope,
      );
      childIndex += 1;
    });
  }

  private add(
    declaration: EntityDeclaration,
    owners: readonly LexicalOwner[],
  ): void {
    const { kind, name, node } = declaration;
    const entity = Object.freeze({
      kind,
      name,
      file: this.file,
      startLine: this.lineAt(node.getStart(this.source)),
      endLine: this.lineAt(node.getEnd()),
      identity: entityIdentity(declaration, this.file, owners),
    });
    this.entities.push(entity);
    if (kind === "class") return;
    const parent = node.parent;
    // ESLint may report a property function at its key, before its body.
    const startOffset =
      ts.isPropertyAssignment(parent) && parent.initializer === node
        ? parent.getStart(this.source)
        : node.getStart(this.source);
    this.spans.push(
      Object.freeze({ entity, startOffset, endOffset: node.getEnd() }),
    );
  }

  /** Compared with the lines Git reports as changed. */
  private lineAt(offset: number): number {
    return lineAt(this.starts, offset);
  }
}

function compareEntities(left: ChangedEntity, right: ChangedEntity): number {
  return (
    compareCodeUnits(left.file, right.file) ||
    left.startLine - right.startLine ||
    left.endLine - right.endLine ||
    compareCodeUnits(left.kind, right.kind) ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.identity, right.identity)
  );
}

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
  if (!SUPPORTED_EXTENSIONS.has(extname(normalizedFile)))
    throw new TypeError("Expected a JavaScript or TypeScript source path");
  const source = parseSource(sourceText, normalizedFile);
  const starts = lineStarts(sourceText);
  const collector = new EntityCollector(source, normalizedFile, starts);
  collector.visit(source, [], [], { nextOrdinal: 0 });
  const { entities, spans } = collector;
  qualifyRepeatedIdentities(entities, spans);
  const result = Object.freeze({
    entities: Object.freeze(entities.sort(compareEntities)),
    spans: Object.freeze(spans),
    lineCount: starts.length,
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
