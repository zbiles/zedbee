import { posix, relative } from "node:path";
import { compareCodeUnits } from "../../shared/compare.js";
import { isRecord } from "../../shared/is-record.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import {
  type PackageManifest,
  invalidData,
  parsePackageManifest,
} from "./package-manifest.js";
import { readPnpmWorkspacePatterns } from "./pnpm-workspace.js";
import { parseJsonData } from "../files/read-json.js";
import { type ProjectSources, readProjectData } from "./project-data.js";
import {
  type SnapshotRegistry,
  pathExists,
} from "../files/snapshot-registry.js";
import {
  ROOT_MANIFEST_PATH,
  allPackageManifests,
  discoverSelectedWorkspaceManifests,
  nestedManifestOrder,
} from "./workspace-manifests.js";
import {
  type CompiledPatterns,
  compileWorkspacePatterns,
  validateWorkspaceSearchLinks,
} from "./workspace-patterns.js";

const MODULE_RESOLUTION_FIELDS = new Set([
  "type",
  "main",
  "module",
  "imports",
  "exports",
  "types",
  "typings",
]);

export interface DiscoveredWorkspace {
  readonly relativeRoot: string;
  readonly canonicalRelativeRoot: string;
  readonly manifestPath: string;
  readonly manifest: PackageManifest;
}

/** Shared state while nested workspaces are discovered, shallowest first. */
interface DiscoveryContext {
  readonly sources: ProjectSources;
  /** No explicit workspace patterns: independent projects may live anywhere. */
  readonly independent: boolean;
  readonly workspaces: DiscoveredWorkspace[];
  readonly patternsByRoot: Map<string, CompiledPatterns>;
}

/** A parsed package.json, with its raw value. */
function parseManifest(contents: string, path: string) {
  const value = parseJsonData(contents, path);
  return { value, manifest: parsePackageManifest(value, path) };
}

async function readRootManifest(
  sources: ProjectSources,
): Promise<PackageManifest | undefined> {
  if (!pathExists(sources.registry, ROOT_MANIFEST_PATH)) return undefined;
  const { manifest } = await readProjectData(
    sources,
    ROOT_MANIFEST_PATH,
    parseManifest,
  );
  return manifest;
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
  const { sources, independent } = context;
  const { registry } = sources;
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
  const { value, manifest } = await readProjectData(
    sources,
    manifestPath,
    parseManifest,
  );
  const pnpmWorkspacePatterns = independent
    ? await readPnpmWorkspacePatterns(sources, relativeRoot)
    : [];
  if (
    !explicitlySelected &&
    pnpmWorkspacePatterns.length === 0 &&
    scopesResolutionOnly(value, relativeRoot, context.workspaces)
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
  readHooks: ProjectSources["readHooks"] = () => undefined,
  openRepaired?: ProjectSources["openRepaired"],
): Promise<readonly DiscoveredWorkspace[]> {
  const sources: ProjectSources = { registry, readHooks, openRepaired };
  const rootManifest = await readRootManifest(sources);
  const workspacePatterns = compileWorkspacePatterns([
    ...(rootManifest?.workspacePatterns ?? []),
    ...(await readPnpmWorkspacePatterns(sources)),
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
    sources,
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
