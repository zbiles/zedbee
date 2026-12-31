import { defined } from "../../../../shared/defined.js";
import { dirname, resolve } from "node:path";
import type * as ts from "typescript";
import { isContainedPath } from "../../../../shared/repository-path.js";
import {
  repositoryPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { installedTypeNames } from "../installed-type-names.js";
import { rememberConfiguredTypes } from "../compiler-options-provenance.js";
import { physicalWorkspaceRelativePath } from "../dependency-resolution-path.js";

function installedTypeRoot(
  { repositoryRoot, snapshotRoot, workspaceAlias }: SnapshotProgramState,
  typeRoot: string,
): string {
  const path = repositoryPath(snapshotRoot, typeRoot);
  // Custom declarations remain in the snapshot; only installed type roots
  // use the project's dependency directory.
  return path?.split("/").includes("node_modules")
    ? resolve(
        repositoryRoot,
        physicalWorkspaceRelativePath(path, workspaceAlias),
      )
    : typeRoot;
}

/** The `@types` directories from the project up to the repository root. */
function defaultTypeRoots(
  { repositoryRoot, snapshotRoot, workspaceAlias }: SnapshotProgramState,
  projectDirectory: string,
): string[] {
  const projectPath = repositoryPath(snapshotRoot, projectDirectory) ?? ".";
  let directory = resolve(
    repositoryRoot,
    physicalWorkspaceRelativePath(projectPath, workspaceAlias),
  );
  const typeRoots: string[] = [];
  while (isContainedPath(repositoryRoot, directory)) {
    typeRoots.push(resolve(directory, "node_modules/@types"));
    if (directory === repositoryRoot) break;
    directory = dirname(directory);
  }
  return typeRoots;
}

/** Makes a project's options safe for a snapshot program, which never emits
 * and reads installed types from the repository. */
export function prepareProjectOptions(
  state: SnapshotProgramState,
  projectOptions: ts.CompilerOptions,
  projectRootNames: readonly string[],
  discoverTypes = false,
): ts.CompilerOptions {
  const { composite, declaration = composite } = projectOptions;
  const prepared: ts.CompilerOptions = {
    ...projectOptions,
    // `composite` turns declarations on. Turning it off must not lose that,
    // or the errors only declarations have.
    ...defined({ declaration }),
    noEmit: true,
    incremental: false,
    composite: false,
  };
  delete prepared.tsBuildInfoFile;
  if (prepared.typeRoots !== undefined) {
    prepared.typeRoots = prepared.typeRoots.map((typeRoot) =>
      installedTypeRoot(state, typeRoot),
    );
  } else {
    const projectDirectory = dirname(
      typeof prepared.configFilePath === "string"
        ? prepared.configFilePath
        : resolve(state.snapshotRoot, projectRootNames[0] ?? "index.ts"),
    );
    prepared.typeRoots = defaultTypeRoots(state, projectDirectory);
    // Preserve the entry project's implicit type discovery. Referenced
    // projects retain their compiler's default when types is omitted.
    if (discoverTypes && prepared.types === undefined)
      prepared.types = installedTypeNames(
        state.dependencies,
        prepared.typeRoots,
      );
  }
  rememberConfiguredTypes(prepared, projectOptions.types);
  return prepared;
}
