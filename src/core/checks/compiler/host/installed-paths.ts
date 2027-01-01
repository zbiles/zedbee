import { dirname, resolve } from "node:path";
import * as ts from "typescript";
import {
  directoryEntries,
  matchFiles,
  type CapturedDirectoryQuery,
  type DirectoryEntries,
} from "../captured-directory.js";
import { physicalWorkspaceRelativePath } from "../dependency-resolution-path.js";
import { typeScriptPathTargets } from "../path-mapping.js";
import {
  repositoryPath,
  type SnapshotProgramState,
} from "./compiler-host-state.js";

const INSTALLED = "node_modules";

/**
 * Where a path written out through `node_modules` leads. A snapshot has no such
 * folder, so the path continues in the real installation, or in the snapshot's
 * copy of a package that the installation links to. Undefined for other paths.
 */
export function installedPath(
  {
    dependencies,
    repositoryRoot,
    snapshotRoot,
    workspaceAlias,
  }: SnapshotProgramState,
  path: string,
): string | undefined {
  const segments = repositoryPath(snapshotRoot, path)?.split("/") ?? [];
  const start = segments.indexOf(INSTALLED) + 1;
  if (start === 0) return undefined;
  const nameLength = segments[start]?.startsWith("@") ? 2 : 1;
  const rest = segments.splice(start + nameLength);
  const folder = resolve(
    repositoryRoot,
    physicalWorkspaceRelativePath(segments.join("/"), workspaceAlias),
  );
  const linked =
    segments.length === start + nameLength
      ? dependencies.repositoryFolder(folder)
      : undefined;
  return linked === undefined
    ? resolve(folder, ...rest)
    : resolve(snapshotRoot, linked, ...rest);
}

interface ImportRequest {
  readonly specifier: string;
  readonly containingFile: string;
  readonly resolutionOptions: ts.CompilerOptions;
}

/** The real paths for an import that is written through `node_modules`, itself or
 * in `paths`, in the order to try them. Empty for other imports. */
export function installedImportPaths(
  state: SnapshotProgramState,
  { specifier, containingFile, resolutionOptions }: ImportRequest,
): readonly string[] {
  const written = ts.isExternalModuleNameRelative(specifier)
    ? [resolve(dirname(containingFile), specifier)]
    : typeScriptPathTargets(state.snapshotRoot, resolutionOptions, specifier);
  const real = written.map((path) => installedPath(state, path) ?? path);
  return real.every((path, index) => path === written[index]) ? [] : real;
}

/** Lists the installed files that a project names a `node_modules` folder for.
 * Without one in the pattern, TypeScript leaves those folders out. */
export function listInstalledFiles(
  state: SnapshotProgramState,
  root: string,
  { extensions, excludes, includes, depth }: CapturedDirectoryQuery,
): string[] {
  const named = includes?.filter((include) =>
    include.split("/").includes(INSTALLED),
  );
  if (named === undefined || named.length === 0) return [];
  const captured = directoryEntries({
    paths: state.files.keys(),
    linkedFolders: state.linkedFolders,
  });
  const realPath = (path: string) =>
    installedPath(state, resolve(path)) ?? resolve(path);
  return matchFiles(
    root,
    extensions,
    excludes,
    named,
    true,
    root,
    depth,
    (path) => {
      const folder = installedPath(state, resolve(path));
      // Leads on to the installation, which no captured folder lists.
      if (folder === undefined)
        return {
          files: [],
          directories: [
            ...(captured.get(resolve(path))?.directories ?? []),
            INSTALLED,
          ],
        };
      return captured.get(folder) ?? installedEntries(state, folder);
    },
    realPath,
  );
}

function installedEntries(
  { dependencies }: SnapshotProgramState,
  folder: string,
): DirectoryEntries {
  return {
    files: dependencies
      .directoryEntries(folder)
      .flatMap(({ name, type }) => (type === "file" ? [name] : [])),
    directories: dependencies.getDirectories(folder),
  };
}
