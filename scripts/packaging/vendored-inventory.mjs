import { copyFileSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { satisfies } from "semver";
import { sha256File } from "../shared/hash.mjs";
import { readJson } from "../shared/json-file.mjs";
import { bundledInventory } from "./bundled-inventory.mjs";

export const VENDORED_INVENTORY_PATH =
  "scripts/packaging/vendored-dependencies.json";
export const vendoredInventory = readJson(
  new URL("./vendored-dependencies.json", import.meta.url),
);
export const VENDORED_FILES = Object.freeze(
  vendoredInventory.packages.flatMap((entry) =>
    entry.files.map((file) => `${entry.destination}/${file.path}`),
  ),
);

function safePackageName(name) {
  return (
    typeof name === "string" &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu.test(name)
  );
}

/** Every entry must sit exactly where its name and owner say it does. */
function assertVendoredPaths(inventory, roots) {
  const identities = new Set();
  for (const entry of inventory.packages) {
    const owner =
      entry.owner === undefined
        ? undefined
        : roots.find((root) => root.name === entry.owner);
    if (
      !safePackageName(entry.name) ||
      (entry.owner !== undefined && owner === undefined) ||
      entry.source !==
        (owner === undefined
          ? `node_modules/${entry.name}`
          : `${owner.source}/node_modules/${entry.name}`) ||
      entry.destination !==
        (owner === undefined
          ? `dist/vendor/${entry.name}`
          : `${owner.destination}/node_modules/${entry.name}`) ||
      identities.has(entry.destination)
    )
      throw new Error("Invalid vendored package path or owner.");
    identities.add(entry.destination);
  }
}

function assertPinnedSource(entry, { manifest, lockfile, roots }) {
  const locked = lockfile.packages?.[entry.source];
  if (
    (entry.owner === undefined &&
      (manifest.devDependencies?.[entry.name] !== entry.version ||
        manifest.dependencies?.[entry.name] !== undefined)) ||
    locked?.version !== entry.version ||
    locked?.integrity !== entry.integrity
  )
    throw new Error(
      `Vendored dependency does not match its pinned source: ${entry.name}`,
    );
  if (entry.owner === undefined) return;
  const owner = roots.find((root) => root.name === entry.owner);
  const range = lockfile.packages[owner.source]?.dependencies?.[entry.name];
  if (typeof range !== "string" || !satisfies(entry.version, range))
    throw new Error(
      `Private helper does not satisfy vendored ${entry.owner}: ${entry.name}`,
    );
}

/** The version a vendored package will load for one of its dependencies. */
function runtimeDependencyVersion(entry, name, context) {
  const { manifest, lockfile, inventory } = context;
  const privateHelper =
    entry.owner === undefined
      ? inventory.packages.find(
          (child) => child.owner === entry.name && child.name === name,
        )
      : undefined;
  const pinned = privateHelper?.version ?? manifest.dependencies?.[name];
  if (pinned !== undefined || entry.owner === undefined) return pinned;
  const packagePath = `node_modules/${name}`;
  const reviewed = bundledInventory.packages.find(
    (candidate) => candidate.path === packagePath,
  );
  const shared = lockfile.packages[packagePath];
  return reviewed !== undefined &&
    shared?.version === reviewed.version &&
    shared?.integrity === reviewed.integrity
    ? shared.version
    : undefined;
}

function assertRuntimeDependencies(entry, context) {
  const locked = context.lockfile.packages[entry.source];
  for (const [name, range] of Object.entries(locked.dependencies ?? {})) {
    const version = runtimeDependencyVersion(entry, name, context);
    if (typeof version !== "string" || !satisfies(version, range))
      throw new Error(
        `Vendored ${entry.name} needs a pinned runtime dependency: ${name}`,
      );
  }
}

export function assertVendoredDependencyLock(
  manifest,
  lockfile,
  inventory = vendoredInventory,
) {
  const roots = inventory.packages.filter((entry) => entry.owner === undefined);
  assertVendoredPaths(inventory, roots);
  const pins = Object.fromEntries(
    roots.map((entry) => [entry.name, entry.version]),
  );
  if (JSON.stringify(manifest.vendoredDependencies) !== JSON.stringify(pins))
    throw new Error("Vendored dependencies must match the reviewed inventory.");
  const context = { manifest, lockfile, inventory, roots };
  for (const entry of inventory.packages) {
    assertPinnedSource(entry, context);
    assertRuntimeDependencies(entry, context);
  }
  // Native optional bindings must be installed for the consumer's platform.
  for (const name of ["oxc-parser", "oxc-resolver"])
    if (manifest.bundleDependencies?.includes(name))
      throw new Error(`Native dependency must not be bundled: ${name}`);
}

function assertSafeVendoredPath(path) {
  if (
    path.includes("\\") ||
    posix.isAbsolute(path) ||
    posix.normalize(path) !== path ||
    path.startsWith("../")
  )
    throw new Error("Invalid vendored file path.");
}

export function copyVendoredDependencies(root, inventory = vendoredInventory) {
  assertVendoredDependencyLock(
    readJson(join(root, "package.json")),
    readJson(join(root, "package-lock.json")),
    inventory,
  );
  for (const entry of inventory.packages) {
    for (const file of entry.files) {
      assertSafeVendoredPath(file.path);
      const source = join(root, entry.source, file.path);
      if (
        !lstatSync(source).isFile() ||
        realpathSync(source) !== source ||
        sha256File(source) !== file.sha256
      )
        throw new Error(
          `Vendored source does not match the reviewed file: ${entry.name}/${file.path}`,
        );
      const destination = join(root, entry.destination, file.path);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
    }
  }
}
