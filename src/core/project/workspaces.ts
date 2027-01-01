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
import {
  type ProjectSources,
  isInvalidData,
  readProjectData,
  wasReadableBefore,
} from "./project-data.js";
import {
  type SnapshotRegistry,
  pathExists,
} from "../files/snapshot-registry.js";
import {
  ROOT_MANIFEST_PATH,
  allPackageManifests,
  discoverSelectedWorkspaceManifests,
  nestedManifestOrder,
  standaloneManifests,
} from "./workspace-manifests.js";
import { workspaceContainsFile } from "./workspace-owner.js";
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
  /** The root of the project whose workspace patterns select this one. */
  readonly listedBy?: string;
}

/** Shared state while nested workspaces are discovered, shallowest first. */
interface DiscoveryContext {
  readonly sources: ProjectSources;
  /** No explicit workspace patterns: independent projects may live anywhere. */
  readonly independent: boolean;
  /** Manifests the repository's workspace patterns select. */
  readonly listed: ReadonlySet<string>;
  readonly workspaces: DiscoveredWorkspace[];
  readonly patternsByRoot: Map<string, CompiledPatterns>;
}

/** A parsed package.json, with its raw value. */
function parseManifest(contents: string, path: string) {
  const value = parseJsonData(contents, path);
  return { value, manifest: parsePackageManifest(value, path) };
}

/**
 * Reads a nested package.json. Templates and test samples often hold ones that
 * are not valid, and package managers never open them, so such a folder counts
 * as a project without settings. That does not hold when a parent project lists
 * it as a workspace, or when this change is what broke the file.
 */
async function readNestedManifest(
  { sources, workspaces }: DiscoveryContext,
  path: string,
  listedByParent: boolean,
) {
  try {
    return await readProjectData(sources, path, parseManifest);
  } catch (error) {
    const insideProject = workspaces.some(({ relativeRoot }) =>
      workspaceContainsFile(relativeRoot, path),
    );
    if (
      listedByParent ||
      !insideProject ||
      !isInvalidData(error) ||
      (await wasReadableBefore(sources, path, parseManifest))
    )
      throw error;
    return parseManifest("{}", path);
  }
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
 * For an independent project: the nearest declaring parent when it selects the
 * project, false when no parent declares patterns, undefined when a parent's
 * patterns exclude it.
 */
function independentSelection(
  context: DiscoveryContext,
  relativeRoot: string,
): string | false | undefined {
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
    ? declaredParent.relativeRoot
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
  const listedBy = independent
    ? independentSelection(context, relativeRoot)
    : context.listed.has(manifestPath) && ".";
  if (listedBy === undefined) return undefined;
  const canonicalRelativeRoot = canonicalRelativeRootOf(
    registry,
    manifestPath,
    relativeRoot,
  );
  const { value, manifest } = await readNestedManifest(
    context,
    manifestPath,
    listedBy !== false,
  );
  const pnpmWorkspacePatterns = independent
    ? await readPnpmWorkspacePatterns(sources, relativeRoot)
    : [];
  if (
    independent &&
    listedBy === false &&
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
  return {
    relativeRoot,
    canonicalRelativeRoot,
    manifestPath,
    manifest,
    ...(listedBy === false ? {} : { listedBy }),
  };
}

export async function discoverWorkspaces(
  registry: SnapshotRegistry,
  options: Partial<Omit<ProjectSources, "registry">> = {},
): Promise<readonly DiscoveredWorkspace[]> {
  const sources: ProjectSources = {
    readHooks: () => undefined,
    ...options,
    registry,
  };
  const rootManifest = await readRootManifest(sources);
  const workspacePatterns = compileWorkspacePatterns([
    ...(rootManifest?.workspacePatterns ?? []),
    ...(await readPnpmWorkspacePatterns(sources)),
  ]);
  validateWorkspaceSearchLinks(registry, workspacePatterns);
  // Explicit workspace patterns remain authoritative. Otherwise, independent
  // projects may live below a non-JavaScript repository root.
  const independent = workspacePatterns.length === 0;
  const listed = new Set(
    discoverSelectedWorkspaceManifests(registry, workspacePatterns),
  );
  const selectedManifestPaths = nestedManifestOrder(
    independent
      ? allPackageManifests(registry)
      : [...listed, ...standaloneManifests(registry)],
  );
  const context: DiscoveryContext = {
    sources,
    independent,
    listed,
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
