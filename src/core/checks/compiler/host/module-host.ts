import * as ts from "typescript";
import { isContainedPath } from "../../../../shared/repository-path.js";
import {
  capturedDirectories,
  dependencyFileAllowed,
  directoryKey,
  isSnapshotPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { installedPath } from "./installed-paths.js";

/** The real path for one the compiler gave, which can be relative to the
 * project's lookup base and go through linked folders. */
export type AbsolutePath = (path: string) => string;

/**
 * The project as it would be on disk with the captured files checked out. Their
 * `node_modules` folders lead to the real installation, so TypeScript finds
 * packages from a snapshot by itself.
 */
export function createModuleHost(
  state: SnapshotProgramState,
  absolutePath: AbsolutePath,
): Required<
  Pick<
    ts.ModuleResolutionHost,
    | "fileExists"
    | "readFile"
    | "directoryExists"
    | "getDirectories"
    | "realpath"
  >
> {
  const { repositoryRoot, packageRoot, typescriptLibraryRoot } = state;
  const { dependencies, files, snapshotDirectories } = state;
  const realPath = (path: string): string => {
    const absolute = absolutePath(path);
    return installedPath(state, absolute) ?? absolute;
  };
  return {
    fileExists: (path) => {
      const real = realPath(path);
      return files.has(real) || dependencyFileAllowed(state, real);
    },
    readFile: (path) => {
      const real = realPath(path);
      const captured = files.get(real);
      if (captured !== undefined) return captured;
      return dependencyFileAllowed(state, real)
        ? dependencies.readFile(real)
        : undefined;
    },
    directoryExists: (path) => {
      const real = realPath(path);
      if (snapshotDirectories.has(directoryKey(real))) return true;
      if (isSnapshotPath(state, real)) return false;
      if (isContainedPath(repositoryRoot, real)) return true;
      return (
        (isContainedPath(packageRoot, real) ||
          isContainedPath(typescriptLibraryRoot, real)) &&
        dependencies.directoryExists(real)
      );
    },
    getDirectories: (path) => {
      const real = realPath(path);
      if (snapshotDirectories.has(directoryKey(real)))
        return capturedDirectories(files, real);
      return isContainedPath(repositoryRoot, real) ||
        isContainedPath(typescriptLibraryRoot, real)
        ? dependencies.getDirectories(real)
        : [];
    },
    realpath: realPath,
  };
}
