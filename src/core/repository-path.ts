import { isAbsolute, relative, sep } from "node:path";
export function normalizeRepositoryPath(path: string): string {
  return path.split(sep).join("/");
}

export function hasEmptyOrDotSegment(path: string): boolean {
  return path
    .split("/")
    .some((part) => part === "" || part === "." || part === "..");
}

export function isContainedPath(root: string, candidate: string): boolean {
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

/** Repository paths are bounded by Unicode code points, not UTF-16 units. */
export const MAX_REPOSITORY_PATH_CODE_POINTS = 4096;

export const MAX_REPOSITORY_SEGMENT_CODE_POINTS = 255;

function exceedsCodePoints(value: string, limit: number): boolean {
  if (value.length <= limit) return false;
  let count = 0;
  for (const _character of value) {
    count += 1;
    if (count > limit) return true;
  }
  return false;
}

function invalidPath(file: unknown): never {
  throw new TypeError("Expected a normalized repository-relative path");
}

export function normalizeRepositoryRelativePath(file: string): string {
  if (
    typeof file !== "string" ||
    file.length === 0 ||
    UNSAFE_PATH_CHARACTER.test(file) ||
    exceedsCodePoints(file, MAX_REPOSITORY_PATH_CODE_POINTS)
  ) {
    return invalidPath(file);
  }
  const portable = file.replaceAll("\\", "/");
  if (
    portable.startsWith("/") ||
    portable.startsWith("//") ||
    WINDOWS_DRIVE.test(portable)
  ) {
    return invalidPath(file);
  }

  const normalized: string[] = [];
  for (const segment of portable.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (
      segment === ".." ||
      UNSAFE_PATH_CHARACTER.test(segment) ||
      exceedsCodePoints(segment, MAX_REPOSITORY_SEGMENT_CODE_POINTS)
    ) {
      return invalidPath(file);
    }
    normalized.push(segment);
  }
  if (normalized.length === 0) return invalidPath(file);
  return normalized.join("/");
}
