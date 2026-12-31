import {
  type BigIntStats,
  lstatSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  hashFile,
  sameFileState,
  validateIdentityObservations,
} from "./file-hashes.js";

function dependencyNames(manifest: Record<string, any>): Map<string, boolean> {
  const result = new Map<string, boolean>();
  for (const kind of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ] as const) {
    const values = manifest[kind];
    if (values === undefined) continue;
    if (!values || typeof values !== "object" || Array.isArray(values))
      throw new ServiceUnavailableError();
    for (const [name, version] of Object.entries(values)) {
      if (
        !/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/u.test(name) ||
        name === "." ||
        name === ".." ||
        typeof version !== "string"
      )
        throw new ServiceUnavailableError();
      const optional =
        kind === "optionalDependencies" ||
        (kind === "peerDependencies" &&
          manifest.peerDependenciesMeta?.[name]?.optional === true);
      if (kind === "optionalDependencies" || !result.has(name) || !optional)
        result.set(name, optional);
    }
  }
  return result;
}

const searchLocationCache = new Map<string, readonly string[]>();

function dependencySearchLocations(root: string): readonly string[] {
  const cached = searchLocationCache.get(root);
  if (cached !== undefined) return cached;
  // Trailing slash asks for package lookup even for names such as punycode
  // that also name a builtin. Declared installed contents still join identity.
  const locations =
    createRequire(join(root, "package.json")).resolve.paths("x/") ?? [];
  const allowed = new Set<string>();
  for (let directory = root; ; directory = dirname(directory)) {
    if (basename(directory) !== "node_modules")
      allowed.add(join(directory, "node_modules"));
    if (directory === dirname(directory)) break;
  }
  const filtered = locations.filter((location) => allowed.has(location));
  searchLocationCache.set(root, filtered);
  return filtered;
}

/** Actual Node package search paths, with global/NODE_PATH roots excluded. */
function resolveDependency(root: string, name: string): string | undefined {
  const locations = dependencySearchLocations(root);
  for (const location of locations) {
    const candidate = join(location, name);
    try {
      const resolved = realpathSync(candidate);
      if (!lstatSync(resolved).isDirectory())
        throw new ServiceUnavailableError();
      return resolved;
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }
  }
  return undefined;
}

interface InstalledFile {
  readonly path: string;
  /** The package folder and the path inside it, as the identity records it. */
  readonly label: string;
}

interface DependencyLink {
  readonly packageRoot: string;
  readonly name: string;
  readonly resolved: string | undefined;
}

/**
 * Every file of an installed package and of the packages it needs. An
 * installation can change while it is read, so what was seen is kept and
 * checked again at the end.
 */
export class InstalledFiles {
  readonly files: InstalledFile[] = [];
  readonly links: DependencyLink[] = [];
  private readonly manifestHashes = new Map<string, string>();
  private readonly observed = new Map<string, BigIntStats>();
  private directories = 0;

  /** Reads only `tree` of the root package, and all of each dependency. */
  constructor(installedRoot: string, tree: string) {
    const root = realpathSync(installedRoot);
    // A set visits the packages added to it during this loop.
    const packages = new Set([root]);
    for (const packageRoot of packages) {
      if (packages.size > LIMITS.service.installedPackages)
        throw new ServiceUnavailableError();
      for (const dependency of this.addDependencies(packageRoot))
        packages.add(dependency);
      if (packageRoot === root) {
        this.addFile(root, join(root, "package.json"));
        this.addDirectory(root, join(root, tree));
      } else this.addDirectory(packageRoot, packageRoot);
    }
  }

  observe(observations: ReadonlyMap<string, BigIntStats>): void {
    for (const [path, observation] of observations)
      this.observed.set(path, observation);
  }

  /**
   * Refuses an installation that changed since it was read, including a
   * package that now resolves elsewhere or was missing before.
   */
  assertUnchanged(hashes: readonly string[]): void {
    for (const [index, { path }] of this.files.entries()) {
      const manifestHash = this.manifestHashes.get(path);
      if (manifestHash !== undefined && manifestHash !== hashes[index])
        throw new ServiceUnavailableError();
    }
    for (const { packageRoot, name, resolved } of this.links)
      if (resolveDependency(packageRoot, name) !== resolved)
        throw new ServiceUnavailableError();
    validateIdentityObservations(this.observed);
  }

  private addDependencies(packageRoot: string): string[] {
    const found: string[] = [];
    for (const [name, optional] of dependencyNames(
      this.readManifest(packageRoot),
    )) {
      const resolved = resolveDependency(packageRoot, name);
      if (resolved === undefined && !optional)
        throw new ServiceUnavailableError();
      this.links.push({ packageRoot, name, resolved });
      if (resolved !== undefined) found.push(resolved);
    }
    return found;
  }

  private readManifest(packageRoot: string): Record<string, any> {
    const path = join(packageRoot, "package.json");
    const { hash, text } = hashFile(path, true);
    this.manifestHashes.set(path, hash);
    const manifest = JSON.parse(text!) as Record<string, any>;
    if (
      !manifest ||
      typeof manifest !== "object" ||
      typeof manifest.name !== "string"
    )
      throw new ServiceUnavailableError();
    return manifest;
  }

  private addFile(packageRoot: string, path: string): void {
    if (this.files.length >= LIMITS.service.installedFiles)
      throw new ServiceUnavailableError();
    this.files.push({
      path,
      label: JSON.stringify([packageRoot, relative(packageRoot, path)]),
    });
  }

  private addDirectory(packageRoot: string, directory: string): void {
    if (++this.directories > LIMITS.service.installedDirectories)
      throw new ServiceUnavailableError();
    const before = lstatSync(directory, { bigint: true });
    if (!before.isDirectory()) throw new ServiceUnavailableError();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) this.addDirectory(packageRoot, path);
      else if (entry.isFile()) this.addFile(packageRoot, path);
      else throw new ServiceUnavailableError();
    }
    if (!sameFileState(before, lstatSync(directory, { bigint: true })))
      throw new ServiceUnavailableError();
    this.observed.set(directory, before);
  }
}
