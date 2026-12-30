import { posix } from "node:path";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafePackagePath(packagePath, allowRoot = false) {
  if (packagePath === "") return allowRoot;
  return (
    typeof packagePath === "string" &&
    !packagePath.includes("\\") &&
    !packagePath.includes("\0") &&
    !packagePath.startsWith("/") &&
    !/^[A-Za-z]:/.test(packagePath) &&
    posix.normalize(packagePath) === packagePath &&
    packagePath !== ".." &&
    !packagePath.startsWith("../")
  );
}

export function assertSafePackagePath(packagePath, allowRoot = false) {
  if (!isSafePackagePath(packagePath, allowRoot)) {
    throw new Error(
      `unsafe package-lock.json path: ${JSON.stringify(packagePath)}`,
    );
  }
}

function isSafeDependencyName(name) {
  if (typeof name !== "string" || name.includes("\\") || name.includes("\0"))
    return false;
  const parts = name.split("/");
  if (name.startsWith("@")) {
    return (
      parts.length === 2 &&
      parts[0].length > 1 &&
      parts[1].length > 0 &&
      parts.every((part) => part !== "." && part !== "..")
    );
  }
  return (
    parts.length === 1 &&
    parts[0] !== "" &&
    parts[0] !== "." &&
    parts[0] !== ".."
  );
}

export function validateDependencyMap(packagePath, field, value) {
  if (value === undefined) return;
  if (!isRecord(value)) {
    throw new Error(
      `invalid package-lock.json ${field} for ${packagePath || "the root package"}`,
    );
  }
  for (const [name, version] of Object.entries(value)) {
    if (!isSafeDependencyName(name)) {
      throw new Error(
        `unsafe package-lock.json path: dependency ${JSON.stringify(name)}`,
      );
    }
    if (typeof version !== "string") {
      throw new Error(
        `invalid package-lock.json ${field} entry ${JSON.stringify(name)} for ${
          packagePath || "the root package"
        }`,
      );
    }
  }
}

function validateLinkTarget(packages, packagePath) {
  const { resolved } = packages[packagePath];
  assertSafePackagePath(resolved);
  if (!Object.hasOwn(packages, resolved)) {
    throw new Error(
      `package-lock.json link ${packagePath} cannot resolve ${resolved}`,
    );
  }
}

function validatePackageRecord(packages, packagePath) {
  const packageMetadata = packages[packagePath];
  assertSafePackagePath(packagePath, true);
  if (!isRecord(packageMetadata)) {
    throw new Error(`invalid package-lock.json package record: ${packagePath}`);
  }
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    validateDependencyMap(packagePath, field, packageMetadata[field]);
  if (
    packageMetadata.peerDependenciesMeta !== undefined &&
    !isRecord(packageMetadata.peerDependenciesMeta)
  ) {
    throw new Error(
      `invalid package-lock.json peerDependenciesMeta for ${packagePath || "the root package"}`,
    );
  }
  if (packageMetadata.link === true) validateLinkTarget(packages, packagePath);
}

export function validateLockfile(lockfile) {
  if (!isRecord(lockfile) || lockfile.lockfileVersion !== 3) {
    throw new Error("package-lock.json must use lockfileVersion 3");
  }
  if (!isRecord(lockfile.packages) || !isRecord(lockfile.packages[""])) {
    throw new Error(
      "package-lock.json must contain an object-valued packages root entry",
    );
  }
  for (const packagePath of Object.keys(lockfile.packages))
    validatePackageRecord(lockfile.packages, packagePath);
}
