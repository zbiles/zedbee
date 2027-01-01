import { resolve } from "node:path";
import type * as ts from "typescript";
import type { LinkedFolders } from "../linked-folders.js";
import { filterCapturedCompilerFiles } from "../captured-directory.js";

export function configHost(
  files: ReadonlyMap<string, string>,
  linkedFolders: LinkedFolders,
): ts.ParseConfigHost {
  const realPath = (path: string) => linkedFolders.realPath(resolve(path));
  return {
    useCaseSensitiveFileNames: true,
    fileExists: (path) => files.has(realPath(path)),
    readFile: (path) => files.get(realPath(path)),
    readDirectory(rootDir, extensions, excludes, includes, depth) {
      return filterCapturedCompilerFiles(
        { paths: files.keys(), linkedFolders },
        resolve(rootDir),
        {
          extensions,
          excludes,
          includes,
          depth,
        },
      );
    },
    trace: () => undefined,
  };
}
