import { join } from "node:path";
import { readJson } from "../shared/json-file.mjs";

// Keep an exact, reviewed inventory: managed runtimes and their transitive
// dependencies must be isolated without admitting arbitrary node_modules files.
// Regenerate explicitly with npm run bundles:generate after dependency updates.
export const BUNDLED_INVENTORY_PATH =
  "scripts/packaging/bundled-dependencies.json";
export const bundledInventory = readJson(
  new URL("./bundled-dependencies.json", import.meta.url),
);

const MANAGED_BUNDLED_DEPENDENCIES = Object.freeze([
  // Dependency Cruiser resolves its optional TypeScript engine from its own
  // location, so it must live alongside the managed compiler too.
  "dependency-cruiser",
  "fdir",
  "formatly",
  "get-tsconfig",
  // Keep Ink and its reconciler beside the private React runtime so their
  // imports never resolve an app installation.
  "ink",
  "jiti",
  "prettier",
  "react",
  "strip-json-comments",
  "typescript",
  "typescript-eslint",
  "unbash",
  "zod",
]);
export const BUNDLED_PACKAGE_NAMES = Object.freeze(
  // npm reports only packages at the top of the bundled node_modules tree.
  bundledInventory.packages
    .filter((entry) => entry.path === `node_modules/${entry.name}`)
    .map((entry) => entry.name)
    .sort(),
);
export const BUNDLED_FILES = Object.freeze(
  bundledInventory.packages.flatMap((entry) =>
    entry.files.map((file) => `${entry.path}/${file}`),
  ),
);

export function assertBundledDependencyLock(manifest, lockfile) {
  if (
    !Array.isArray(manifest.bundleDependencies) ||
    JSON.stringify([...manifest.bundleDependencies].sort()) !==
      JSON.stringify([...MANAGED_BUNDLED_DEPENDENCIES].sort())
  ) {
    throw new Error(
      "Package must bundle the managed engines and private application runtimes.",
    );
  }
  for (const entry of bundledInventory.packages) {
    const locked = lockfile.packages?.[entry.path];
    if (
      locked?.version !== entry.version ||
      locked?.integrity !== entry.integrity
    ) {
      throw new Error(
        `Bundled dependency inventory does not match the lockfile: ${entry.path}`,
      );
    }
  }
  for (const name of MANAGED_BUNDLED_DEPENDENCIES) {
    const entry = bundledInventory.packages.find(
      (entry) => entry.path === `node_modules/${name}`,
    );
    if (
      entry === undefined ||
      manifest.dependencies?.[name] !== entry.version
    ) {
      throw new Error(
        `Bundled ${name} must match the pinned managed dependency.`,
      );
    }
  }
}

export function assertBundledPackagesInstalled(root) {
  for (const entry of bundledInventory.packages) {
    const installed = readJson(join(root, entry.path, "package.json"));
    if (installed.name !== entry.name || installed.version !== entry.version) {
      throw new Error(
        `Bundled dependency does not match the reviewed inventory: ${entry.path}`,
      );
    }
  }
}
