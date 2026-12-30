import type { WorkspaceInspection } from "./types.js";
import { posix, relative } from "node:path";
import picomatch from "picomatch";
import { parse as parseYaml } from "yaml";
import {
  normalizeRepositoryPath,
  readBoundedRepositoryData,
  readJsonData,
  type ContainedFileReadHooks,
} from "./read-json.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";
import {
  RepositoryInspectionError,
  type DependencyDeclaration,
  type DependencySection,
} from "./types.js";
import { compareCodeUnits } from "../shared/compare.js";
import { isRecord } from "../shared/is-record.js";

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "peerDependencies",
] as const satisfies readonly DependencySection[];

const MODULE_RESOLUTION_FIELDS = new Set([
  "type",
  "main",
  "module",
  "imports",
  "exports",
  "types",
  "typings",
]);

export interface PackageManifest {
  readonly name?: string;
  readonly packageManager?: string;
  readonly workspacePatterns: readonly string[];
  readonly dependencyNames: ReadonlySet<string>;
  readonly productionDependencyNames: ReadonlySet<string>;
  readonly developmentDependencyNames: ReadonlySet<string>;
  readonly dependencyDeclarations: readonly DependencyDeclaration[];
}

export interface DiscoveredWorkspace {
  readonly relativeRoot: string;
  readonly canonicalRelativeRoot: string;
  readonly manifestPath: string;
  readonly manifest: PackageManifest;
}

export type ReadHooksResolver = (
  repositoryPath: string,
) => ContainedFileReadHooks | undefined;

function invalidData(path: string): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    `Zedbee found invalid repository data in ${path}.`,
  );
}

function readStringArray(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalidData(path);
  }
  return Object.freeze([...value]);
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  throw invalidData(path);
}

function readWorkspacePatterns(
  value: Record<string, unknown>,
  path: string,
): readonly string[] {
  const workspaces = value.workspaces;
  if (workspaces === undefined) return [];
  if (Array.isArray(workspaces)) return readStringArray(workspaces, path);
  if (isRecord(workspaces) && workspaces.packages !== undefined)
    return readStringArray(workspaces.packages, path);
  throw invalidData(path);
}

interface DependencySets {
  readonly names: Set<string>;
  readonly production: Set<string>;
  readonly development: Set<string>;
  readonly declarations: DependencyDeclaration[];
}

function readDependencySection(
  value: Record<string, unknown>,
  section: DependencySection,
  path: string,
  sets: DependencySets,
): void {
  const dependencies = value[section];
  if (dependencies === undefined) return;
  if (!isRecord(dependencies)) throw invalidData(path);
  const bucket =
    section === "devDependencies" ? sets.development : sets.production;
  for (const dependencyName of Object.keys(dependencies).sort(
    compareCodeUnits,
  )) {
    const specifier = dependencies[dependencyName];
    if (typeof specifier !== "string") throw invalidData(path);
    sets.names.add(dependencyName);
    bucket.add(dependencyName);
    sets.declarations.push(
      Object.freeze({ name: dependencyName, specifier, section }),
    );
  }
}

export function parsePackageManifest(
  value: unknown,
  path: string,
): PackageManifest {
  if (!isRecord(value)) {
    throw invalidData(path);
  }
  const name = optionalString(value.name, path);
  const packageManager = optionalString(value.packageManager, path);
  const workspacePatterns = readWorkspacePatterns(value, path);
  const sets: DependencySets = {
    names: new Set(),
    production: new Set(),
    development: new Set(),
    declarations: [],
  };
  for (const section of DEPENDENCY_SECTIONS)
    readDependencySection(value, section, path, sets);

  return {
    ...(name === undefined ? {} : { name }),
    ...(packageManager === undefined ? {} : { packageManager }),
    workspacePatterns,
    dependencyNames: sets.names,
    productionDependencyNames: sets.production,
    developmentDependencyNames: sets.development,
    dependencyDeclarations: Object.freeze(sets.declarations),
  };
}

function pathExists(registry: SnapshotRegistry, path: string): boolean {
  return registry.resolve(path)?.targetKind === "file";
}

function normalizeWorkspacePattern(pattern: string): string {
  const negated = pattern.startsWith("!");
  const rawPattern = negated ? pattern.slice(1) : pattern;
  const normalized = rawPattern
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
  if (
    normalized === "" ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw invalidData("workspace configuration");
  }
  return negated ? `!${normalized}` : normalized;
}

function compileWorkspacePatterns(input: readonly string[]) {
  const normalized = input.map(normalizeWorkspacePattern);
  const positive = normalized.filter((pattern) => !pattern.startsWith("!"));
  const negative = normalized
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  try {
    const includes = positive.map((pattern) =>
      picomatch(pattern, { dot: true }),
    );
    const excludes = negative.map((pattern) =>
      picomatch(pattern, { dot: true }),
    );
    return {
      length: normalized.length,
      bases: positive.map((pattern) => picomatch.scan(pattern).base),
      matches: (path: string) =>
        includes.some((match) => match(path)) &&
        !excludes.some((match) => match(path)),
    };
  } catch {
    throw invalidData("workspace configuration");
  }
}

const compiledWorkspacePatterns = new WeakMap<
  readonly string[],
  ReturnType<typeof compileWorkspacePatterns>
>();

export function matchesWorkspacePattern(
  path: string,
  patterns: readonly string[],
): boolean {
  if (!Object.isFrozen(patterns))
    return compileWorkspacePatterns(patterns).matches(path);
  let compiled = compiledWorkspacePatterns.get(patterns);
  if (compiled === undefined) {
    compiled = compileWorkspacePatterns(patterns);
    compiledWorkspacePatterns.set(patterns, compiled);
  }
  return compiled.matches(path);
}

function discoverSelectedWorkspaceManifests(
  registry: SnapshotRegistry,
  patterns: ReturnType<typeof compileWorkspacePatterns>,
): readonly string[] {
  if (patterns.length === 0) {
    return [];
  }
  const manifests = new Set<string>();
  for (const entry of registry.entries()) {
    if (
      entry.targetKind === "file" &&
      posix.basename(entry.repositoryPath) === "package.json"
    ) {
      const workspaceRoot = posix.dirname(entry.repositoryPath);
      if (workspaceRoot !== "." && patterns.matches(workspaceRoot)) {
        manifests.add(entry.repositoryPath);
      }
    }

    if (
      entry.kind === "symlink" &&
      entry.targetKind === "directory" &&
      patterns.matches(entry.repositoryPath)
    ) {
      const manifestPath = posix.join(entry.repositoryPath, "package.json");
      if (pathExists(registry, manifestPath)) {
        manifests.add(manifestPath);
      }
    }
  }
  return [...manifests];
}

export async function readPnpmWorkspacePatterns(
  registry: SnapshotRegistry,
  readHooks: ReadHooksResolver,
  relativeRoot = ".",
): Promise<readonly string[]> {
  const repositoryPath = posix.join(relativeRoot, "pnpm-workspace.yaml");
  if (!pathExists(registry, repositoryPath)) {
    return [];
  }
  const contents = await readBoundedRepositoryData(
    registry,
    repositoryPath,
    readHooks(repositoryPath),
  );
  let parsed: unknown;
  try {
    parsed = parseYaml(contents);
  } catch {
    throw new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      `Zedbee could not parse ${repositoryPath} as YAML.`,
    );
  }
  if (!isRecord(parsed) || parsed.packages === undefined) {
    throw invalidData(repositoryPath);
  }
  return readStringArray(parsed.packages, repositoryPath);
}

function validateWorkspaceSearchLinks(
  registry: SnapshotRegistry,
  patterns: ReturnType<typeof compileWorkspacePatterns>,
  relativeRoot = ".",
): void {
  const { bases } = patterns;
  for (const [path, failure] of registry.unavailableSymlinks ?? []) {
    // An excluded file cannot be a workspace directory. Required source and
    // configuration paths are checked separately by repository inspection.
    if (failure.reason === "excluded-symlink" && failure.targetKind === "file")
      continue;
    const local = posix.relative(relativeRoot, path);
    if (local === ".." || local.startsWith("../")) continue;
    if (
      bases.some(
        (base) =>
          base === "" ||
          base === local ||
          local.startsWith(`${base}/`) ||
          base.startsWith(`${local}/`),
      )
    )
      throw failure;
  }
}

const ROOT_MANIFEST_PATH = "package.json";

type CompiledPatterns = ReturnType<typeof compileWorkspacePatterns>;

/** Shared state while nested workspaces are discovered, shallowest first. */
interface DiscoveryContext {
  readonly registry: SnapshotRegistry;
  readonly readHooks: ReadHooksResolver;
  /** No explicit workspace patterns: independent projects may live anywhere. */
  readonly independent: boolean;
  readonly workspaces: DiscoveredWorkspace[];
  readonly patternsByRoot: Map<string, CompiledPatterns>;
}

async function readRootManifest(
  registry: SnapshotRegistry,
  readHooks: ReadHooksResolver,
): Promise<PackageManifest | undefined> {
  if (!pathExists(registry, ROOT_MANIFEST_PATH)) return undefined;
  return parsePackageManifest(
    await readJsonData(
      registry,
      ROOT_MANIFEST_PATH,
      readHooks(ROOT_MANIFEST_PATH),
    ),
    ROOT_MANIFEST_PATH,
  );
}

function allPackageManifests(registry: SnapshotRegistry): readonly string[] {
  return registry
    .entries()
    .filter(
      (entry) =>
        entry.targetKind === "file" &&
        posix.basename(entry.repositoryPath) === "package.json",
    )
    .map((entry) => entry.repositoryPath);
}

/** Unique non-root manifests, shallowest first, then by code unit. */
function nestedManifestOrder(paths: readonly string[]): readonly string[] {
  return [...new Set(paths.map(normalizeRepositoryPath))]
    .filter((path) => path !== ROOT_MANIFEST_PATH)
    .sort(
      (left, right) =>
        left.split("/").length - right.split("/").length ||
        compareCodeUnits(left, right),
    );
}

/**
 * For an independent project: true when its nearest declaring parent selects
 * it, false when no parent declares patterns, undefined when a parent's
 * patterns exclude it.
 */
function independentSelection(
  context: DiscoveryContext,
  relativeRoot: string,
): boolean | undefined {
  const declaredParent = context.workspaces
    .filter(
      (workspace) =>
        relativeRoot.startsWith(`${workspace.relativeRoot}/`) &&
        (context.patternsByRoot.get(workspace.relativeRoot)?.length ?? 0) > 0,
    )
    .sort(
      (left, right) => right.relativeRoot.length - left.relativeRoot.length,
    )[0];
  if (declaredParent === undefined) return false;
  const patterns = context.patternsByRoot.get(declaredParent.relativeRoot);
  return patterns?.matches(
    posix.relative(declaredParent.relativeRoot, relativeRoot),
  ) === true
    ? true
    : undefined;
}

function canonicalRelativeRootOf(
  registry: SnapshotRegistry,
  manifestPath: string,
  relativeRoot: string,
): string {
  const registeredManifest = registry.resolve(manifestPath);
  if (registeredManifest?.targetKind !== "file") {
    throw invalidData(manifestPath);
  }
  const registeredWorkspace = registry.resolve(relativeRoot);
  if (registeredWorkspace?.targetKind !== "directory") {
    throw invalidData(manifestPath);
  }
  const canonicalRelativeRoot =
    registeredWorkspace.canonicalPath !== registeredWorkspace.absolutePath
      ? normalizeRepositoryPath(
          relative(registry.snapshotRoot, registeredWorkspace.canonicalPath),
        )
      : relativeRoot;
  return canonicalRelativeRoot === "" ? "." : canonicalRelativeRoot;
}

/** A nested package.json that only scopes module resolution under a project. */
function scopesResolutionOnly(
  manifestValue: unknown,
  relativeRoot: string,
  workspaces: readonly DiscoveredWorkspace[],
): boolean {
  return (
    workspaces.some(
      (workspace) =>
        workspace.relativeRoot === "." ||
        relativeRoot.startsWith(`${workspace.relativeRoot}/`),
    ) &&
    isRecord(manifestValue) &&
    Object.keys(manifestValue).length > 0 &&
    Object.keys(manifestValue).every((key) => MODULE_RESOLUTION_FIELDS.has(key))
  );
}

async function discoverWorkspace(
  context: DiscoveryContext,
  manifestPath: string,
): Promise<DiscoveredWorkspace | undefined> {
  const { registry, readHooks, independent } = context;
  const relativeRoot = posix.dirname(manifestPath);
  const explicitlySelected = independent
    ? independentSelection(context, relativeRoot)
    : true;
  if (explicitlySelected === undefined) return undefined;
  const canonicalRelativeRoot = canonicalRelativeRootOf(
    registry,
    manifestPath,
    relativeRoot,
  );
  const manifestValue = await readJsonData(
    registry,
    manifestPath,
    readHooks(manifestPath),
  );
  const manifest = parsePackageManifest(manifestValue, manifestPath);
  const pnpmWorkspacePatterns = independent
    ? await readPnpmWorkspacePatterns(registry, readHooks, relativeRoot)
    : [];
  if (
    !explicitlySelected &&
    pnpmWorkspacePatterns.length === 0 &&
    scopesResolutionOnly(manifestValue, relativeRoot, context.workspaces)
  ) {
    // A nested package.json can scope module resolution without defining a
    // separate project; its sources retain their existing project owner.
    return undefined;
  }
  if (independent) {
    const patterns = compileWorkspacePatterns([
      ...manifest.workspacePatterns,
      ...pnpmWorkspacePatterns,
    ]);
    validateWorkspaceSearchLinks(registry, patterns, relativeRoot);
    context.patternsByRoot.set(relativeRoot, patterns);
  }
  return { relativeRoot, canonicalRelativeRoot, manifestPath, manifest };
}

export async function discoverWorkspaces(
  registry: SnapshotRegistry,
  readHooks: ReadHooksResolver = () => undefined,
): Promise<readonly DiscoveredWorkspace[]> {
  const rootManifest = await readRootManifest(registry, readHooks);
  const workspacePatterns = compileWorkspacePatterns([
    ...(rootManifest?.workspacePatterns ?? []),
    ...(await readPnpmWorkspacePatterns(registry, readHooks)),
  ]);
  validateWorkspaceSearchLinks(registry, workspacePatterns);
  // Explicit workspace patterns remain authoritative. Otherwise, independent
  // projects may live below a non-JavaScript repository root.
  const independent = workspacePatterns.length === 0;
  const selectedManifestPaths = nestedManifestOrder(
    independent
      ? allPackageManifests(registry)
      : discoverSelectedWorkspaceManifests(registry, workspacePatterns),
  );
  const context: DiscoveryContext = {
    registry,
    readHooks,
    independent,
    workspaces: [],
    patternsByRoot: new Map(),
  };
  if (rootManifest !== undefined) {
    context.workspaces.push({
      relativeRoot: ".",
      canonicalRelativeRoot: ".",
      manifestPath: ROOT_MANIFEST_PATH,
      manifest: rootManifest,
    });
  }
  for (const manifestPath of selectedManifestPaths) {
    const workspace = await discoverWorkspace(context, manifestPath);
    if (workspace !== undefined) context.workspaces.push(workspace);
  }
  return context.workspaces.sort((left, right) =>
    compareCodeUnits(left.relativeRoot, right.relativeRoot),
  );
}

export function findWorkspace(
  inspection: import("./types.js").RepositoryInspection,
  relativeRoot: string,
): WorkspaceInspection | undefined {
  return inspection.workspaces.find(
    (workspace) => workspace.relativeRoot === relativeRoot,
  );
}
