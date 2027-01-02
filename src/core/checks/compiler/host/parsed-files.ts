import * as ts from "typescript";
import type { CapturedDependencies } from "#src/core/checks/cache/captured-dependencies.js";

interface ParseRequest {
  /** The name the program uses, which TypeScript writes on the parsed file. */
  readonly name: string;
  readonly absolute: string;
  readonly source: string;
  readonly format: ts.ResolutionMode;
}

type ParseOnce = (
  request: ParseRequest,
  parse: () => ts.SourceFile,
) => ts.SourceFile;

const registry = ts.createDocumentRegistry(true);
const parsedFiles = new WeakMap<
  CapturedDependencies,
  Map<string, ts.SourceFile>
>();

/**
 * Parses each installed declaration file once for all the programs of one
 * check. A repository often has several configs that lead to the same few
 * thousand of them. Programs share one only when every option that affects
 * parsing is the same, which is TypeScript's own rule for projects in an editor.
 *
 * Never share the project's own sources. The checker marks on the parsed file
 * what is used, so one project would hide what another leaves unused.
 */
export function sharedParser(
  dependencies: CapturedDependencies,
  options: ts.CompilerOptions,
): ParseOnce {
  const parsed =
    parsedFiles.get(dependencies) ?? new Map<string, ts.SourceFile>();
  parsedFiles.set(dependencies, parsed);
  const settings = registry.getKeyForCompilationSettings(options);
  return ({ name, absolute, source, format }, parse) => {
    const key = [name, absolute, format, settings].join("\0");
    const previous = parsed.get(key);
    if (previous?.text === source) return previous;
    const file = parse();
    parsed.set(key, file);
    return file;
  };
}
