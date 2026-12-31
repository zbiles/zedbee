import { leavesFolder } from "../../../shared/repository-path.js";
import { posix } from "node:path";

export const WINDOWS_PATH = /^[A-Za-z]:[/\\]/u;
export const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

const FILE_OR_NETWORK_URL = /^(?:file|https?|data):/iu;

/**
 * Names given meaning by a bundler or runtime, such as `/logo.svg` in Vite or
 * `virtual:routes`. They match no captured file, so nothing is read for them.
 */
export function namesNoRepositoryFile(specifier: string): boolean {
  if (specifier.includes("\\") || WINDOWS_PATH.test(specifier)) return false;
  if (specifier.startsWith("/")) return !specifier.startsWith("//");
  return URL_SCHEME.test(specifier) && !FILE_OR_NETWORK_URL.test(specifier);
}

export function isContainedImportSpecifier(
  sourcePath: string,
  specifier: string,
): boolean {
  if (
    specifier.includes("\\") ||
    posix.isAbsolute(specifier) ||
    WINDOWS_PATH.test(specifier) ||
    (URL_SCHEME.test(specifier) &&
      !specifier.startsWith("node:") &&
      !specifier.startsWith("bun:"))
  )
    return false;
  if (!specifier.startsWith(".")) return true;
  const resolved = posix.normalize(
    posix.join(posix.dirname(sourcePath), specifier),
  );
  return !leavesFolder(resolved);
}
