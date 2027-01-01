import { normalizeRepositoryPath } from "../../../shared/repository-path.js";
import { posix } from "node:path";

export interface WorkspaceDirectoryAlias {
  readonly relativeRoot: string;
  readonly canonicalRelativeRoot: string;
}

/** The selected snapshot, not a mutable checkout symlink, establishes the
 * physical installation location for a declared linked project. */
export function physicalWorkspaceRelativePath(
  path: string,
  alias?: WorkspaceDirectoryAlias,
): string {
  if (alias === undefined) return path;
  const normalized = normalizeRepositoryPath(path);
  if (
    normalized !== alias.relativeRoot &&
    !normalized.startsWith(`${alias.relativeRoot}/`)
  )
    return path;
  return posix.join(
    alias.canonicalRelativeRoot,
    normalized.slice(alias.relativeRoot.length),
  );
}
