import { defined } from "../../../shared/defined.js";
import { Lang, parse, type SgNode } from "@ast-grep/napi";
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

/** What the parser reports for code it cannot read, or had to complete. */
const BROKEN = { rule: { any: [{ kind: "ERROR" }, { regex: "^$" }] } };

function errorIndex(root: SgNode): number | undefined {
  return root
    .findAll(BROKEN)
    .find(
      // An empty file is not broken.
      (node) => node.kind() === "ERROR" || node.parent() !== null,
    )
    ?.range().start.index;
}

export function parseStructuralSource(
  language: Lang,
  file: string,
  source: string,
): { root: SgNode; normalized: boolean } {
  const root = parse(language, source).root();
  const error = errorIndex(root);
  if (error === undefined) return { root, normalized: false };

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
      const retried = parse(language, compatible).root();
      if (errorIndex(retried) === undefined)
        return { root: retried, normalized: true };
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
