import { join } from "node:path";
import { readJson } from "../shared/json-file.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import { npmPack } from "./npm-pack.mjs";
import { packageFilePaths } from "./pack-output.mjs";
import { refreshPackManifests } from "./pack-manifests.mjs";

function packedFilePaths(root) {
  return withTemporaryDirectory("zedbee-bundled-inventory-", (scratch) => {
    refreshPackManifests(root);
    return packageFilePaths(
      npmPack({
        cwd: root,
        directory: root,
        cache: join(scratch, "cache"),
        destination: scratch,
      }),
    );
  });
}

function lockedPackageEntry(root, lockfile, packagePath) {
  const installed = readJson(join(root, packagePath, "package.json"));
  const locked = lockfile.packages[packagePath];
  if (
    installed.version !== locked.version ||
    typeof locked.integrity !== "string"
  ) {
    throw new Error(
      `Bundled dependency does not match the lockfile: ${packagePath}`,
    );
  }
  return {
    path: packagePath,
    name: installed.name,
    version: installed.version,
    integrity: locked.integrity,
    files: [],
  };
}

/** List every file npm bundles, grouped by the locked package it came from. */
export function buildBundledInventory(root) {
  const lockfile = readJson(join(root, "package-lock.json"));
  const packagePaths = Object.keys(lockfile.packages)
    .filter((path) => path.startsWith("node_modules/"))
    .sort((left, right) => right.length - left.length);
  const packages = new Map();
  for (const path of packedFilePaths(root)) {
    if (!path.startsWith("node_modules/")) continue;
    const packagePath = packagePaths.find((candidate) =>
      path.startsWith(`${candidate}/`),
    );
    if (packagePath === undefined)
      throw new Error(`Untracked bundled file: ${path}`);
    let entry = packages.get(packagePath);
    if (entry === undefined) {
      entry = lockedPackageEntry(root, lockfile, packagePath);
      packages.set(packagePath, entry);
    }
    entry.files.push(path.slice(packagePath.length + 1));
  }
  for (const entry of packages.values()) entry.files.sort();
  return {
    schemaVersion: 1,
    packages: [...packages.values()].sort((left, right) =>
      left.path.localeCompare(right.path, "en"),
    ),
  };
}
