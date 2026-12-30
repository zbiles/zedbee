import { readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { compareText } from "../shared/compare-text.mjs";
import { isContainedPath } from "../shared/contained-path.mjs";
import { assertSafePackagePath } from "./lockfile-validation.mjs";
import { findProductionDependencies } from "./production-dependencies.mjs";

function isLicenseFilename(filename) {
  return /^(?:licen[cs]e|copying|notice)(?:[.\-_]|$)/i.test(filename);
}

function portableRelativePath(root, target) {
  return relative(root, target).split(sep).join("/");
}

function assertContainedPath(root, target, sourcePath) {
  if (!isContainedPath(root, target)) {
    throw new Error(
      `unsafe package-lock.json path: ${JSON.stringify(sourcePath)}`,
    );
  }
}

function lexicalPackageDirectory(root, packagePath) {
  assertSafePackagePath(packagePath);
  const packageDirectory = resolve(root, ...packagePath.split("/"));
  assertContainedPath(root, packageDirectory, packagePath);
  return packageDirectory;
}

async function resolvePackageDirectory(root, packagePath) {
  const lexicalDirectory = lexicalPackageDirectory(root, packagePath);
  const packageJsonPath = join(lexicalDirectory, "package.json");
  const resolvedPackageJsonPath = await realpath(packageJsonPath);
  const packageDirectory = await realpath(lexicalDirectory);
  assertContainedPath(root, packageDirectory, packagePath);
  assertContainedPath(
    root,
    resolvedPackageJsonPath,
    `${packagePath}/package.json`,
  );
  return { packageDirectory, packageJsonPath: resolvedPackageJsonPath };
}

async function findLegalFiles(root, packageDirectory) {
  const entries = await readdir(packageDirectory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && isLicenseFilename(entry.name))
    .map((entry) => entry.name)
    .sort(compareText)
    .map((filename) =>
      portableRelativePath(root, join(packageDirectory, filename)),
    );
}

async function readLockfile(root) {
  const lockfilePath = join(root, "package-lock.json");
  let source;
  try {
    const resolvedLockfilePath = await realpath(lockfilePath);
    assertContainedPath(root, resolvedLockfilePath, "package-lock.json");
    source = await readFile(resolvedLockfilePath, "utf8");
  } catch (error) {
    throw new Error(`unable to read package-lock.json: ${error.message}`, {
      cause: error,
    });
  }

  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`invalid package-lock.json JSON: ${error.message}`, {
      cause: error,
    });
  }
}

/** Vendored tools remain shipped production code even when their original
 * npm package is needed only at build time. */
async function readVendoredDependencies(root) {
  try {
    const manifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    );
    return manifest.vendoredDependencies;
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Read the installed manifest; platform-specific packages may be absent. */
async function readInstalledPackage(root, dependency) {
  if (dependency.conditional) return undefined;
  try {
    const { packageDirectory, packageJsonPath } = await resolvePackageDirectory(
      root,
      dependency.packagePath,
    );
    return {
      packageDirectory,
      packageMetadata: JSON.parse(await readFile(packageJsonPath, "utf8")),
    };
  } catch (error) {
    if (!dependency.optional || error?.code !== "ENOENT") throw error;
    return undefined;
  }
}

async function inventoryEntry(root, lockfile, dependency) {
  const installed = await readInstalledPackage(root, dependency);
  const packageMetadata =
    installed?.packageMetadata ?? lockfile.packages[dependency.packagePath];
  const legalFiles = installed
    ? await findLegalFiles(root, installed.packageDirectory)
    : [];
  return {
    name: packageMetadata.name ?? dependency.name,
    version: packageMetadata.version ?? null,
    license: packageMetadata.license ?? null,
    repository: packageMetadata.repository ?? null,
    licenseFile: legalFiles[0] ?? null,
    legalFiles,
    dependencyPath: dependency.dependencyPath,
  };
}

function compareInventoryEntries(left, right) {
  return (
    compareText(left.name ?? "", right.name ?? "") ||
    compareText(left.version ?? "", right.version ?? "") ||
    compareText(
      left.dependencyPath.join("\u0000"),
      right.dependencyPath.join("\u0000"),
    )
  );
}

export async function buildProductionInventory(root) {
  const canonicalRoot = await realpath(root);
  const lockfile = await readLockfile(canonicalRoot);
  const reachable = findProductionDependencies(
    lockfile,
    await readVendoredDependencies(canonicalRoot),
  );
  const packages = [];
  for (const dependency of reachable)
    packages.push(await inventoryEntry(canonicalRoot, lockfile, dependency));
  return {
    schemaVersion: 1,
    packages: packages.sort(compareInventoryEntries),
  };
}
