import * as ts from "typescript";
import {
  compilerNodeIdentity,
  type SnapshotProgramState,
} from "./compiler-host-state.js";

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
