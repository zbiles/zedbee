import { builtinModules } from "node:module";
import type * as ts from "typescript";
import { configuredTypesForProgram } from "../typescript/compiler-options-provenance.js";
import { packageName } from "./package-name.js";

const CANNOT_FIND_NODE_NAME = 2591;
const CANNOT_FIND_TYPES = 2688;
const CANNOT_FIND_JSX_RUNTIME = 2875;
const IMPLICIT_ANY_MODULE = 7016;

const MISSING_PACKAGE_CODES: ReadonlySet<number> = new Set([
  2307,
  CANNOT_FIND_NODE_NAME,
  CANNOT_FIND_TYPES,
  CANNOT_FIND_JSX_RUNTIME,
  IMPLICIT_ANY_MODULE,
]);

/** Problems in the program's options and its own, non-library sources. */
export function projectDiagnostics(
  program: ts.Program,
): readonly ts.Diagnostic[] {
  return [
    ...program.getOptionsDiagnostics(),
    ...program
      .getSourceFiles()
      .filter(
        (file) =>
          !program.isSourceFileFromExternalLibrary(file) &&
          !program.isSourceFileDefaultLibrary(file),
      )
      .flatMap((file) => program.getSemanticDiagnostics(file)),
  ];
}

function namedSpecifier(diagnostic: ts.Diagnostic): string | undefined {
  const text =
    typeof diagnostic.messageText === "string"
      ? diagnostic.messageText
      : diagnostic.messageText.messageText;
  return /(?:module path|module|definition file for) '([^']+)'/u.exec(
    text,
  )?.[1];
}

function namedPackage(
  code: number,
  specifier: string | undefined,
): string | undefined {
  if (code === CANNOT_FIND_NODE_NAME) return "@types/node";
  if (specifier === undefined) return undefined;
  return builtinModules.includes(specifier) ||
    builtinModules.includes(specifier.replace(/^node:/u, ""))
    ? "@types/node"
    : packageName(specifier);
}

/** True when the program's own `types` option leaves Node's types out. */
function excludesNodeTypes(program: ts.Program): boolean {
  const configured = configuredTypesForProgram(program);
  return (
    configured !== undefined &&
    !configured.includes("node") &&
    !configured.includes("@types/node")
  );
}

/** Packages whose absence would explain the diagnostic, most direct first. */
export function packagesNamedBy(
  diagnostic: ts.Diagnostic,
  program: ts.Program,
): readonly string[] {
  const { code } = diagnostic;
  if (!MISSING_PACKAGE_CODES.has(code)) return [];
  const specifier = namedSpecifier(diagnostic);
  const name = namedPackage(code, specifier);
  if (name === undefined) return [];
  if (name === "@types/node" && excludesNodeTypes(program)) return [];
  const mayNeedTypes =
    code === CANNOT_FIND_TYPES ||
    code === IMPLICIT_ANY_MODULE ||
    (code === CANNOT_FIND_JSX_RUNTIME &&
      /\/jsx(?:-dev)?-runtime$/u.test(specifier!));
  if (!mayNeedTypes) return [name];
  return [
    name,
    name.startsWith("@")
      ? `@types/${name.slice(1).replace("/", "__")}`
      : `@types/${name}`,
  ];
}
