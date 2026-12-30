import { resolve } from "node:path";
import type * as ts from "typescript";
import { filterCapturedCompilerFiles } from "./captured-directory.js";

export function configHost(
  snapshotRoot: string,
  files: ReadonlyMap<string, string>,
): ts.ParseConfigHost {
  return {
    useCaseSensitiveFileNames: true,
    fileExists: (path) => files.has(resolve(path)),
    readFile: (path) => files.get(resolve(path)),
    readDirectory(rootDir, extensions, excludes, includes, depth) {
      return filterCapturedCompilerFiles(
        files.keys(),
        resolve(rootDir),
        extensions,
        excludes,
        includes,
        depth,
      );
    },
    trace: () => undefined,
  };
}
