import {
  countLines,
  type LineCounts,
} from "../../../shared/line-similarity.js";
import { sha256Hex } from "../../../shared/sha256.js";
import * as ts from "typescript";
import type { LIMITS } from "../../../shared/settings/limits.js";
import type { MetricEntitySpan } from "./entities.js";
import { entityIdentityPrefix } from "./source-identity.js";

export interface SourceMoveFile {
  readonly source: string;
  readonly entities: readonly MetricEntitySpan[];
  readonly policyIdentity: string;
}

interface Token {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface SourceMoveEntity extends MetricEntitySpan {
  readonly tokens: readonly Token[];
  /** Read only when nothing simpler matches it. */
  readonly lines: () => LineCounts;
}

export type SourceMoveLimits = Record<keyof typeof LIMITS.sourceMoves, number>;
export type SelectedFiles = [string, SourceMoveFile][];
export type Entity = MetricEntitySpan["entity"];

export interface CollectState {
  readonly limits: SourceMoveLimits;
  readonly started: number;
  readonly signal: AbortSignal | undefined;
  tokenCount: number;
  entityTokenCount: number;
  readonly keys: Map<SourceMoveEntity, string>;
  readonly policies: Map<SourceMoveEntity, string>;
}

/** The identity without its kind and file. */
export function payload(entity: Entity): string {
  return entity.identity.slice(
    entityIdentityPrefix(entity.kind, entity.file).length,
  );
}

/** What same-named siblings share: the identity without its ordinal. */
export function family(entity: Entity): string {
  const member = payload(entity).replace(/^occurrence=[0-9]+\//u, "");
  return member === `${entity.kind}=${encodeURIComponent(entity.name)}`
    ? entity.name
    : member;
}

function assertWithinTime(state: CollectState): void {
  if (performance.now() - state.started > state.limits.runMs)
    throw new RangeError("budget");
}

function parseSource(file: string, source: string): ts.SourceFile {
  // Directive comments can alter analysis; arbitrary comments cannot establish equivalence.
  if (/\b(?:eslint|@ts-|@jsx|istanbul|c8\s+ignore)/u.test(source))
    // Dropping a file would also erase retained occurrences, allowing a copy
    // to consume their baseline. Decline the whole optional match instead.
    throw new SyntaxError("unsupported directive context");
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  if (
    (parsed as ts.SourceFile & { parseDiagnostics: readonly unknown[] })
      .parseDiagnostics.length > 0
  )
    throw new SyntaxError("parse");
  return parsed;
}

function leadingDirectives(parsed: ts.SourceFile): string[] {
  const directives: string[] = [];
  for (const statement of parsed.statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      break;
    directives.push(statement.expression.getText(parsed));
  }
  return directives;
}

function sourceTokens(parsed: ts.SourceFile, state: CollectState): Token[] {
  const tokens: Token[] = [];
  const visit = (node: ts.Node): void => {
    assertWithinTime(state);
    const children = node.getChildren(parsed);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    if (
      node.kind === ts.SyntaxKind.EndOfFileToken ||
      node.kind === ts.SyntaxKind.SyntaxList
    )
      return;
    tokens.push({
      start: node.getStart(parsed),
      end: node.getEnd(),
      text: `${node.kind}:${node.getText(parsed)}`,
    });
    if (++state.tokenCount > state.limits.tokens)
      throw new RangeError("budget");
  };
  visit(parsed);
  return tokens;
}

function spanTokens(
  tokens: readonly Token[],
  span: MetricEntitySpan,
  state: CollectState,
): Token[] {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (tokens[middle]!.start < span.startOffset) low = middle + 1;
    else high = middle;
  }
  const selected: Token[] = [];
  for (
    let index = low;
    index < tokens.length && tokens[index]!.end <= span.endOffset;
    index++
  ) {
    if (++state.entityTokenCount > state.limits.tokens)
      throw new RangeError("budget");
    selected.push(tokens[index]!);
  }
  return selected;
}

function collectFile(
  file: string,
  value: SourceMoveFile,
  state: CollectState,
): SourceMoveEntity[] {
  state.signal?.throwIfAborted();
  assertWithinTime(state);
  const parsed = parseSource(file, value.source);
  const directives = leadingDirectives(parsed);
  const tokens = sourceTokens(parsed, state);
  return value.entities.map((span) => {
    state.signal?.throwIfAborted();
    assertWithinTime(state);
    const entity = {
      ...span,
      tokens: spanTokens(tokens, span, state),
      lines: () =>
        countLines(
          value.source.slice(span.startOffset, span.endOffset).split(/\r?\n/u),
        ),
    };
    const key = sha256Hex(
      JSON.stringify([
        span.entity.kind,
        family(span.entity),
        directives,
        entity.tokens.map((token) => token.text),
      ]),
    );
    state.keys.set(entity, key);
    state.policies.set(entity, value.policyIdentity);
    return entity;
  });
}

export function collectMoveEntities(
  files: SelectedFiles,
  state: CollectState,
): SourceMoveEntity[] {
  return files.flatMap(([file, value]) => collectFile(file, value, state));
}
