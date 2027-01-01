import { leavesFolder } from "../../../shared/repository-path.js";
import { posix } from "node:path";
import type { ICruiseResult } from "dependency-cruiser";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import {
  isContainedImportSpecifier,
  namesNoRepositoryFile,
  WINDOWS_PATH,
} from "../../../core/checks/project/import-specifier.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

export function validateSpecifier(sourcePath: string, specifier: string): void {
  if (
    !namesNoRepositoryFile(specifier) &&
    !isContainedImportSpecifier(sourcePath, specifier)
  )
    throw new TypeError("Dependency import escaped the snapshot");
}

export function validateContainedRegistry(registry: SnapshotRegistry): void {
  // Dependency-cruiser uses native reads; its entire input tree must be safe.
  for (const [path] of registry.unavailableSymlinks ?? []) {
    throw new CheckIncompleteError({
      code: "DEPENDENCY_ARCHITECTURE_UNSAFE_LINK",
      message:
        "Dependency architecture analysis cannot safely resolve this symbolic link.",
      path,
      remediation:
        "Provide a link to a tracked target inside the repository or remove the runtime link from the selected snapshot, then retry.",
    });
  }
}

/** An unresolved import keeps its written form, such as "../gone.js". */
export function validateContainedGraph(result: ICruiseResult): void {
  const unsafe = (path: string): boolean =>
    leavesFolder(path) || posix.isAbsolute(path) || WINDOWS_PATH.test(path);
  const read = [
    ...result.modules
      .filter(({ couldNotResolve }) => couldNotResolve !== true)
      .map(({ source }) => source),
    ...result.modules
      .flatMap(({ dependencies }) => dependencies)
      .filter(({ couldNotResolve }) => !couldNotResolve)
      .map(({ resolved }) => resolved),
  ];
  if (read.some((path) => unsafe(path.replaceAll("\\", "/"))))
    throw new TypeError("Dependency graph escaped the snapshot");
}
