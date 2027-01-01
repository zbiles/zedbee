import { defined } from "../../../shared/defined.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { typescriptDiagnosticMessage } from "../../../core/checks/failures/typescript-message.js";

import { recordDiagnosticDetail } from "../../../core/checks/results/diagnostic-capture.js";
import { resolve } from "node:path";
import * as ts from "typescript";
import type {
  Observation,
  Severity,
  SourceLocation,
} from "../../../core/findings/types.js";
import { pathBelowRoot } from "../../../shared/repository-path.js";

function repositoryPath(
  snapshotRoot: string,
  fileName: string,
): string | undefined {
  return pathBelowRoot(snapshotRoot, resolve(fileName));
}

function severity(category: ts.DiagnosticCategory): Severity {
  if (category === ts.DiagnosticCategory.Error) return "error";
  if (category === ts.DiagnosticCategory.Warning) return "warning";
  return "info";
}

function privateMessageIdentity(
  message: string,
  snapshotRoot: string,
  repositoryRoot: string,
): string {
  const normalized = message
    .split(snapshotRoot)
    .join("<snapshot>")
    .split(repositoryRoot)
    .join("<repository>")
    .replaceAll("\\", "/")
    .replace(/(^|[\s("'`])(?:[A-Za-z]:\/|\/)[^\s'"`<>]+/gu, "$1<path>");
  return sha256Hex(normalized);
}

function diagnosticLocation(
  diagnostic: ts.Diagnostic,
  path: string | undefined,
): SourceLocation | undefined {
  const position =
    diagnostic.file !== undefined && diagnostic.start !== undefined
      ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
      : undefined;
  const endPosition =
    diagnostic.file !== undefined &&
    diagnostic.start !== undefined &&
    diagnostic.length !== undefined
      ? diagnostic.file.getLineAndCharacterOfPosition(
          diagnostic.start + diagnostic.length,
        )
      : undefined;
  const location =
    path === undefined
      ? undefined
      : {
          file: path,
          ...(position === undefined
            ? {}
            : {
                startLine: position.line + 1,
                startColumn: position.character + 1,
              }),
          ...(endPosition === undefined
            ? {}
            : {
                endLine: endPosition.line + 1,
                endColumn: endPosition.character + 1,
              }),
        };
  return location;
}

export function convertTypescriptDiagnostic(
  diagnostic: ts.Diagnostic,
  snapshotRoot: string,
  repositoryRoot: string,
  /** Where the file really is. */
  fileName = diagnostic.file?.fileName,
): Observation | undefined {
  const rule = `typescript/TS${diagnostic.code}`;
  const sanitized = typescriptDiagnosticMessage(diagnostic.code);
  const flattened = ts.flattenDiagnosticMessageText(
    diagnostic.messageText,
    " ",
  );
  const messageIdentity = privateMessageIdentity(
    flattened,
    snapshotRoot,
    repositoryRoot,
  );
  const path =
    fileName === undefined ? undefined : repositoryPath(snapshotRoot, fileName);
  if (fileName !== undefined && path === undefined) return undefined;
  const location = diagnosticLocation(diagnostic, path);
  const scope =
    location === undefined
      ? `repository:${messageIdentity.slice(0, 16)}`
      : `${location.file}:${location.startLine ?? 0}:${location.startColumn ?? 0}`;
  const observation: Observation = {
    check: "types",
    rule,
    identity: `${rule}:${scope}`,
    comparisonIdentity: messageIdentity,
    severity: severity(diagnostic.category),
    message: sanitized,
    ...defined({ location }),
  };
  recordDiagnosticDetail(
    observation,
    // The sentences below the first repeat it for the parts of a type.
    typeof diagnostic.messageText === "string"
      ? diagnostic.messageText
      : diagnostic.messageText.messageText,
    snapshotRoot,
    diagnostic.file?.text,
  );
  return observation;
}
