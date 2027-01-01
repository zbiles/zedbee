import { dirname, resolve } from "node:path";
import * as ts from "typescript";
import { dependencyResolutionContainingFile } from "../dependency-resolution-path.js";
import { linkedPackageHosts } from "../workspace-link.js";
import {
  createSnapshotModuleHost,
  type AbsolutePath,
} from "./compiler-host-resolution.js";
import {
  isSnapshotPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";
import { installedPath } from "./installed-paths.js";

/**
 * Resolves the `types` list and `/// <reference types>` comments. A snapshot has
 * no `node_modules`, so names it cannot find are looked up from the project.
 */
export function createTypeReferenceResolver(
  state: SnapshotProgramState,
  absolutePath: AbsolutePath,
  moduleHost: ts.ModuleResolutionHost,
  setsTypeRoots: boolean,
): NonNullable<ts.CompilerHost["resolveTypeReferenceDirectiveReferences"]> {
  const snapshotHost = createSnapshotModuleHost(state, absolutePath);
  return (references, containingFile, redirectedReference, options, source) => {
    // TypeScript looks for the `types` list among installed packages only when
    // the project has no `typeRoots`. Ours stand in for the default ones.
    const installedOptions = { ...options };
    if (!setsTypeRoots) delete installedOptions.typeRoots;
    const installedFile = dependencyResolutionContainingFile(
      state.repositoryRoot,
      state.snapshotRoot,
      containingFile,
      state.workspaceAlias,
    );
    return references.map((reference) => {
      const [name, mode] =
        typeof reference === "string"
          ? [reference, undefined]
          : [
              reference.fileName,
              reference.resolutionMode ?? source?.impliedNodeFormat,
            ];
      const resolveFrom = (
        from: string,
        lookupOptions: ts.CompilerOptions,
        host = moduleHost,
        request = name,
      ) =>
        ts.resolveTypeReferenceDirective(
          request,
          from,
          lookupOptions,
          host,
          redirectedReference,
          undefined,
          mode,
        );
      const found = resolveFrom(containingFile, options);
      if (
        found.resolvedTypeReferenceDirective !== undefined ||
        !isSnapshotPath(state, containingFile)
      )
        return found;
      if (ts.isExternalModuleNameRelative(name)) {
        const written = resolve(dirname(containingFile), name);
        return resolveFrom(
          containingFile,
          installedOptions,
          moduleHost,
          installedPath(state, written) ?? written,
        );
      }
      const linkHost = linkedPackageHosts(
        { ...state, snapshotHost },
        name,
        installedFile,
      )?.snapshot;
      const linked =
        linkHost &&
        resolveFrom(
          containingFile,
          { ...installedOptions, preserveSymlinks: false },
          linkHost,
        );
      return linked?.resolvedTypeReferenceDirective === undefined
        ? resolveFrom(installedFile, installedOptions)
        : linked;
    });
  };
}
