import * as ts from "typescript";
import {
  compilerNodeIdentity,
  isSnapshotPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";

/**
 * Also finds the build output of referenced projects, which a snapshot does not
 * have. While TypeScript creates a program it makes the program's own host say
 * that such a file exists, and then reads the source it is built from.
 */
export function withProjectOutputs(
  state: SnapshotProgramState,
  programHost: ts.CompilerHost,
  lookup: ts.ModuleResolutionHost,
): ts.ModuleResolutionHost {
  const isOutside = (path: string) =>
    !isSnapshotPath(state, path) ||
    path.split(/[\\/]/u).includes("node_modules");
  return {
    ...lookup,
    fileExists: (path) =>
      lookup.fileExists(path) ||
      (!isOutside(path) && programHost.fileExists(path)),
    directoryExists: (path) =>
      lookup.directoryExists?.(path) === true ||
      (!isOutside(path) && programHost.directoryExists?.(path) === true),
  };
}

/** Records that a project's build output depends on its source, so that a change
 * to the source reaches the code that imports the output. */
export function rememberOutputs(
  { snapshotRoot, edges }: SnapshotProgramState,
  project: ts.ParsedCommandLine,
): void {
  const identity = (path: string) => compilerNodeIdentity(snapshotRoot, path);
  for (const source of project.fileNames) {
    if (/\.(?:d\.[cm]?ts|json)$/u.test(source)) continue;
    for (const output of ts.getOutputFileNames(project, source, false))
      if (/\.d\.[cm]?ts$/u.test(output))
        edges.set(identity(output), new Set([identity(source)]));
  }
}
