import { LIMITS } from "./settings/limits.js";
import { isAbsolute, relative, sep } from "node:path";

const POSIX = sep === "/";

/** An empty, "." or ".." part, or a slash at the end. */
const UNRESOLVED_PART = /\/\.{0,2}(?:\/|$)/;

function isResolved(path: string): boolean {
  return path.startsWith("/") && !UNRESOLVED_PART.test(path);
}

/** Whether comparing the text of two paths is enough. Node's `relative` resolves
 * both first, which adds up over the many thousand lookups of one type check. */
function areResolved(root: string, path: string): boolean {
  return POSIX && isResolved(path) && isResolved(root);
}

export function normalizeRepositoryPath(path: string): string {
  return POSIX ? path : path.replaceAll(sep, "/");
}

/** The path from `root` to `path`, with forward slashes on every platform. */
export function relativeRepositoryPath(root: string, path: string): string {
  if (areResolved(root, path) && path.startsWith(`${root}/`))
    return path.slice(root.length + 1);
  return normalizeRepositoryPath(relative(root, path));
}

/** Whether a path is inside the root, not counting the root itself. */
export function isBelowPath(root: string, path: string): boolean {
  return relative(root, path) !== "" && isContainedPath(root, path);
}

/** A path below the root, or undefined for the root itself and anything outside. */
export function pathBelowRoot(root: string, path: string): string | undefined {
  return isBelowPath(root, path)
    ? relativeRepositoryPath(root, path)
    : undefined;
}

/** Whether a repository path is the folder or below it; "." holds everything. */
export function isInFolder(folder: string, path: string): boolean {
  return folder === "." || path === folder || path.startsWith(`${folder}/`);
}

/** Whether a normalized relative path with forward slashes climbs out of its folder. */
export function leavesFolder(path: string): boolean {
  return path === ".." || path.startsWith("../");
}

export function hasEmptyOrDotSegment(path: string): boolean {
  return path
    .split("/")
    .some((part) => part === "" || part === "." || part === "..");
}

export function isContainedPath(root: string, candidate: string): boolean {
  if (areResolved(root, candidate))
    return candidate === root || candidate.startsWith(`${root}/`);
  const pathFromRoot = relative(root, candidate);
  return (
    pathFromRoot === "" ||
    (!isAbsolute(pathFromRoot) &&
      pathFromRoot !== ".." &&
      !pathFromRoot.startsWith(`..${sep}`))
  );
}

const WINDOWS_DRIVE = /^[A-Za-z]:/;

export const UNSAFE_PATH_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function exceedsCodePoints(value: string, limit: number): boolean {
  if (value.length <= limit) return false;
  let count = 0;
  for (const _character of value) {
    count += 1;
    if (count > limit) return true;
  }
  return false;
}

function invalidPath(): never {
  throw new TypeError("Expected a normalized repository-relative path");
}

export function normalizeRepositoryRelativePath(file: string): string {
  if (
    typeof file !== "string" ||
    file.length === 0 ||
    UNSAFE_PATH_CHARACTER.test(file) ||
    exceedsCodePoints(file, LIMITS.results.pathCodePoints)
  ) {
    return invalidPath();
  }
  const portable = file.replaceAll("\\", "/");
  if (
    portable.startsWith("/") ||
    portable.startsWith("//") ||
    WINDOWS_DRIVE.test(portable)
  ) {
    return invalidPath();
  }

  const normalized: string[] = [];
  for (const segment of portable.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (
      segment === ".." ||
      UNSAFE_PATH_CHARACTER.test(segment) ||
      exceedsCodePoints(segment, LIMITS.results.pathSegmentCodePoints)
    ) {
      return invalidPath();
    }
    normalized.push(segment);
  }
  if (normalized.length === 0) return invalidPath();
  return normalized.join("/");
}

/** Names a folder in a message, where "." alone would be unclear. */
export function folderLabel(relativePath: string): string {
  return relativePath === "." ? "the repository root" : relativePath;
}
