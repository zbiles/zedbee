import { defined } from "../../../shared/defined.js";
import { Lang, parse, type SgNode, type SgRoot } from "@ast-grep/napi";
import * as ts from "typescript";
import { familiarSource } from "./familiar-source.js";
import { safeExpectedToken } from "../../../core/checks/failures/structural-parse-failures.js";

interface ParsePosition {
  readonly line: number;
  readonly column: number;
  readonly typescriptCode?: number;
  readonly expectedToken?: string;
}

export class StructuralParseError extends Error {
  constructor(readonly position: ParsePosition) {
    super("Structural security analysis failed.");
  }
}

export function structuralNodes(root: SgRoot): readonly SgNode[] {
  const found: SgNode[] = [];
  const visit = (node: SgNode): void => {
    found.push(node);
    for (const child of node.children()) visit(child);
  };
  visit(root.root());
  return found;
}

function errorIndex(nodes: readonly SgNode[]): number | undefined {
  const error = nodes.find((node, index) => {
    if (node.kind() === "ERROR") return true;
    if (index === 0) return false;
    const { start, end } = node.range();
    return start.index === end.index;
  });
  return error?.range().start.index;
}

export function parseStructuralSource(
  language: Lang,
  file: string,
  source: string,
): { nodes: readonly SgNode[]; normalized: boolean } {
  const nodes = structuralNodes(parse(language, source));
  const error = errorIndex(nodes);
  if (error === undefined) return { nodes, normalized: false };

  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    language === Lang.Tsx ? ts.ScriptKind.TSX : undefined,
  );
  // Read parser diagnostics without emitting, including for declaration files.
  const { parseDiagnostics: diagnostics } = parsed as ts.SourceFile & {
    readonly parseDiagnostics: readonly ts.DiagnosticWithLocation[];
  };
  const syntaxError = diagnostics.find(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  const position = parsed.getLineAndCharacterOfPosition(
    syntaxError?.start ?? error,
  );
  if (syntaxError === undefined) {
    const compatible = familiarSource(parsed);
    if (compatible !== source) {
      const retried = structuralNodes(parse(language, compatible));
      if (errorIndex(retried) === undefined)
        return { nodes: retried, normalized: true };
    }
  }
  const expectedToken =
    syntaxError?.code === 1005 && typeof syntaxError.messageText === "string"
      ? safeExpectedToken(
          /^'([^']+)' expected\.$/u.exec(syntaxError.messageText)?.[1],
        )
      : undefined;
  throw new StructuralParseError({
    line: position.line + 1,
    column: position.character + 1,
    ...defined({ expectedToken }),
    ...(syntaxError === undefined ? {} : { typescriptCode: syntaxError.code }),
  });
}
