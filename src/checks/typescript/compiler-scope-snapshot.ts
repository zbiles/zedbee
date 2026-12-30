import { relativeRepositoryPath } from "../../shared/repository-path.js";
import { LIMITS } from "../../shared/settings/limits.js";
import { dirname, resolve } from "node:path";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../core/project/types.js";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import { isContainedPath as within } from "../../shared/repository-path.js";
import { ProofLimit, type ProofSession } from "./compiler-scope-session.js";
import { proofDigest, readProofInput } from "./compiler-scope-witnesses.js";

/** What the proof knows about one snapshot side. Paths are absolute except in
 * `signature`. Resolution may add entries as it asks about new paths. */
export interface SnapshotScope {
  readonly session: ProofSession;
  readonly inspection: RepositoryInspection;
  readonly side: WorkspaceInspection;
  readonly texts: Map<string, string>;
  readonly signature: Map<string, string>;
  textBytes: number;
  readonly inventory: Set<string>;
  readonly absentPaths: Set<string>;
  readonly directories: Set<string>;
  readonly localJsonInputs: Set<string>;
  readonly localStyleInputs: Set<string>;
}

export class SnapshotLookup extends Error {
  constructor(readonly path: string) {
    super("Uninventoried resolution input");
  }
}

export function createSnapshotScope(
  session: ProofSession,
  inspection: RepositoryInspection,
  side: WorkspaceInspection,
): SnapshotScope {
  return {
    session,
    inspection,
    side,
    texts: new Map(),
    signature: new Map(),
    textBytes: 0,
    inventory: new Set(),
    absentPaths: new Set(),
    directories: new Set(),
    localJsonInputs: new Set(),
    localStyleInputs: new Set(),
  };
}

export function snapshotRelative(scope: SnapshotScope, path: string): string {
  return relativeRepositoryPath(scope.inspection.snapshotRoot, path);
}

/** Reads one input into the bounded text budget, signature and witnesses. */
async function addInput(
  scope: SnapshotScope,
  path: string,
  limit: number,
): Promise<string> {
  const { inspection, session } = scope;
  const remaining = Math.floor(
    (LIMITS.compilerProof.totalBytes - scope.textBytes) / 2,
  );
  if (remaining <= 0) throw new Error("Proof text limit");
  const text = await readProofInput(
    inspection.snapshotRoot,
    path,
    Math.min(limit, remaining),
    session.context.signal,
  );
  scope.textBytes += text.length * 2;
  scope.texts.set(resolve(inspection.snapshotRoot, path), text);
  if (!session.changes.localNpmInputs.has(path))
    scope.signature.set(path, proofDigest(text));
  session.witnesses.push({
    root: inspection.snapshotRoot,
    path,
    digest: proofDigest(text),
    limit,
  });
  return text;
}

export async function readWorkspaceInputs(
  scope: SnapshotScope,
  inputPaths: ReadonlySet<string>,
): Promise<void> {
  const { inspection, side, inventory, texts } = scope;
  for (const path of inputPaths)
    await addInput(
      scope,
      path,
      side.sourceFiles.includes(path)
        ? LIMITS.compilerProof.sourceBytes
        : LIMITS.compilerProof.configBytes,
    );
  // The production host can see all captured repository source files. Resolve
  // their names too; an edge outside this workspace prevents narrowing.
  for (const w of inspection.workspaces)
    for (const path of w.sourceFiles)
      inventory.add(resolve(inspection.snapshotRoot, path));
  for (const w of inspection.workspaces) {
    inventory.add(resolve(inspection.snapshotRoot, w.manifestPath));
    if (!texts.has(resolve(inspection.snapshotRoot, w.manifestPath)))
      await addInput(scope, w.manifestPath, LIMITS.compilerProof.configBytes);
  }
}

function lockEntryIsSelfContained(path: string, entry: unknown): boolean {
  if (
    path !== "" &&
    (!path.startsWith("node_modules/") ||
      path.includes("\\") ||
      path.split("/").some((part) => part === ".." || part === "."))
  )
    return false;
  return !(
    typeof entry !== "object" ||
    entry === null ||
    ("link" in entry && entry.link === true) ||
    ("resolved" in entry &&
      typeof entry.resolved === "string" &&
      /^(?:file:|link:|workspace:|[.\/])/iu.test(entry.resolved))
  );
}

/** Reads the lockfiles of this workspace and every changed root. False when one
 * could install or link anything from outside its own project. */
export async function separateLocksAreSelfContained(
  scope: SnapshotScope,
): Promise<boolean> {
  const { inspection, side, texts } = scope;
  const { changes, changedPaths } = scope.session;
  const roots = new Set([
    side.relativeRoot,
    ...changedPaths.map((path) => path.split("/")[0]!),
  ]);
  for (const root of roots) {
    if (!changes.separateNpmRoots.has(root)) return false;
    const packageText = texts.get(
      resolve(inspection.snapshotRoot, root, "package.json"),
    );
    const packageManifest = JSON.parse(packageText ?? "null");
    if (packageManifest === null || packageManifest.workspaces !== undefined)
      return false;
    const lock = JSON.parse(
      await addInput(
        scope,
        `${root}/package-lock.json`,
        LIMITS.compilerProof.lockfileBytes,
      ),
    );
    if (
      !lock?.packages ||
      ![2, 3].includes(lock.lockfileVersion) ||
      Array.isArray(lock.packages) ||
      typeof lock.packages !== "object"
    )
      return false;
    for (const [path, entry] of Object.entries(lock.packages))
      if (!lockEntryIsSelfContained(path, entry)) return false;
  }
  return true;
}

function possibleManifestPaths(scope: SnapshotScope): ReadonlySet<string> {
  const { inspection, inventory } = scope;
  const manifests = new Set<string>();
  for (const path of inventory) {
    let directory = dirname(path);
    while (within(inspection.snapshotRoot, directory)) {
      manifests.add(
        snapshotRelative(scope, resolve(directory, "package.json")),
      );
      if (manifests.size > LIMITS.compilerProof.edges) throw new ProofLimit();
      if (directory === inspection.snapshotRoot) break;
      directory = dirname(directory);
    }
  }
  return manifests;
}

/** TypeScript may prefer a nested directory's package.json to index.ts.
 * Inventory its possible presence before treating index files as a closed
 * graph. Unsupported nested manifests retain full analyzer coverage. */
export async function witnessAbsentNestedManifests(
  scope: SnapshotScope,
): Promise<boolean> {
  const { inspection, session, absentPaths } = scope;
  const manifests = possibleManifestPaths(scope);
  const knownManifests = new Set(
    inspection.workspaces.map((w) => w.manifestPath),
  );
  for (const path of manifests) {
    if (knownManifests.has(path)) continue;
    session.context.signal?.throwIfAborted();
    const registry = await captureSnapshotRegistry(inspection.snapshotRoot, [
      path,
    ]);
    if (
      registry.resolve(path) !== undefined ||
      registry.entries().some((e) => e.kind === "symlink")
    )
      return false;
    session.witnesses.push({
      root: inspection.snapshotRoot,
      path,
      limit: LIMITS.compilerProof.configBytes,
    });
    absentPaths.add(resolve(inspection.snapshotRoot, path));
  }
  return true;
}

/** Completes the inventory with every text read so far and its directories. */
export function indexInventory(scope: SnapshotScope): void {
  const { inspection, texts, inventory, directories } = scope;
  for (const path of texts.keys()) inventory.add(path);
  for (const path of inventory) {
    let directory = dirname(path);
    while (within(inspection.snapshotRoot, directory)) {
      directories.add(directory);
      if (directory === inspection.snapshotRoot) break;
      directory = dirname(directory);
    }
  }
}

/** Adds what the snapshot holds at an uninventoried path, or its absence. */
async function witnessLookup(
  scope: SnapshotScope,
  absolute: string,
): Promise<void> {
  const { inspection, session, side } = scope;
  const path = snapshotRelative(scope, absolute);
  const registry = await captureSnapshotRegistry(inspection.snapshotRoot, [
    path,
  ]);
  session.context.signal?.throwIfAborted();
  if (registry.entries().some((e) => e.kind === "symlink"))
    throw Error("Unsupported resolution alias");
  const entry = registry.resolve(path);
  if (entry?.targetKind === "file") {
    // A regular JSON module inside an unchanged separately locked project
    // is a compiler input with no import graph of its own. Retain its full
    // contents in the two-snapshot signature and the proof witnesses.
    if (
      !session.separateInstall ||
      !/\.(?:json|css)$/iu.test(path) ||
      !path.startsWith(`${side.relativeRoot}/`) ||
      session.changes.unclassifiedPaths.has(path)
    )
      throw Error("Unsupported resolution metadata");
    const text = await addInput(scope, path, LIMITS.compilerProof.sourceBytes);
    if (/\.json$/iu.test(path)) {
      JSON.parse(text);
      scope.localJsonInputs.add(absolute);
    } else {
      scope.localStyleInputs.add(absolute);
    }
    scope.inventory.add(absolute);
  } else if (entry?.targetKind === "directory") {
    scope.directories.add(absolute);
    session.witnesses.push({
      root: inspection.snapshotRoot,
      path,
      limit: 0,
      directory: true,
    });
  } else {
    scope.absentPaths.add(absolute);
    session.witnesses.push({
      root: inspection.snapshotRoot,
      path,
      limit: 0,
    });
  }
}

/** Repeats a synchronous resolution until every snapshot path it asks about
 * has been witnessed. */
export async function resolveSnapshotMetadata<T>(
  scope: SnapshotScope,
  operation: () => T,
): Promise<T> {
  const { context, charge } = scope.session;
  for (;;) {
    context.signal?.throwIfAborted();
    try {
      return operation();
    } catch (error) {
      if (!(error instanceof SnapshotLookup)) throw error;
      charge();
      await witnessLookup(scope, error.path);
    }
  }
}
