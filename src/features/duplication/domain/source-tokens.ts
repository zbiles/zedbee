import { LIMITS } from "../../../shared/settings/limits.js";
import ts from "typescript";
import { ContainedFileSizeError } from "../../../core/files/open-contained-file.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { forEachConcurrently } from "./concurrency.js";

export interface SourceToken {
  readonly kind: number;
  readonly text: string;
  /** Byte offsets, the unit jscpd reports. */
  readonly start: number;
  readonly end: number;
  readonly line: number;
}

interface TokenizedSource {
  readonly file: string;
  readonly tokens: readonly SourceToken[];
  readonly text: string;
  readonly valid: boolean;
}

export type DuplicationSourceIndex = ReadonlyMap<string, TokenizedSource>;

export async function loadDuplicationSources(
  registry: SnapshotRegistry,
  files: readonly string[],
  signal: AbortSignal,
): Promise<DuplicationSourceIndex> {
  const paths = [...new Set(files)].sort();
  const result = new Map<string, TokenizedSource>();
  await forEachConcurrently(paths, 4, async (file) => {
    signal.throwIfAborted();
    let text: string;
    try {
      text = await readContainedFile(registry, file, {
        maxBytes: LIMITS.duplication.sourceBytes,
      });
    } catch (error) {
      if (!(error instanceof ContainedFileSizeError)) throw error;
      result.set(file, { file, tokens: [], text: "", valid: false });
      return;
    }
    signal.throwIfAborted();
    const kind = /\.tsx$/iu.test(file)
      ? ts.ScriptKind.TSX
      : /\.jsx$/iu.test(file)
        ? ts.ScriptKind.JSX
        : /\.(?:js|mjs|cjs)$/iu.test(file)
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      kind,
    );
    const tokens: SourceToken[] = [];
    let scanned = 0;
    let scannedBytes = 0;
    const byteOffset = (position: number): number => {
      scannedBytes += Buffer.byteLength(text.slice(scanned, position));
      scanned = position;
      return scannedBytes;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isJSDoc(node)) return;
      const children = node.getChildren(source);
      if (children.length) {
        for (const child of children) visit(child);
        return;
      }
      if (
        node.kind === ts.SyntaxKind.EndOfFileToken ||
        node.kind === ts.SyntaxKind.SyntaxList
      )
        return;
      const start = node.getStart(source);
      const end = node.getEnd();
      if (end > start)
        tokens.push({
          kind: node.kind,
          text: text.slice(start, end),
          start: byteOffset(start),
          end: byteOffset(end),
          line: source.getLineAndCharacterOfPosition(start).line + 1,
        });
    };
    visit(source);
    const diagnostics = (
      source as ts.SourceFile & { parseDiagnostics: readonly unknown[] }
    ).parseDiagnostics;
    result.set(file, {
      file,
      tokens,
      text,
      valid: diagnostics.length === 0,
    });
  });
  return result;
}
