import type { BigIntStats } from "node:fs";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { RepositoryInspectionError } from "./types.js";
import { compareCodeUnits } from "../shared/compare.js";
import { unsafePath } from "./paths.js";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
  normalizeRepositoryPath,
} from "../shared/repository-path.js";

export const IGNORED_DIRECTORY_NAMES = [
  "node_modules",
  ".venv",
  ".git",
  ".zedbee",
  ".snapshot",
  ".snapshots",
  "generated",
  "vendor",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
] as const;

const IGNORED_DIRECTORY_SET: ReadonlySet<string> = new Set(
  IGNORED_DIRECTORY_NAMES,
);

/** True when any `/`-separated segment of the path is an ignored directory name. */
export function hasIgnoredDirectorySegment(path: string): boolean {
  return path.split("/").some((part) => IGNORED_DIRECTORY_SET.has(part));
}

export interface SnapshotIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

export interface SnapshotRegistryEntry {
  readonly repositoryPath: string;
  readonly absolutePath: string;
  readonly canonicalPath: string;
  readonly kind: "directory" | "file" | "symlink";
  readonly targetKind: "directory" | "file";
  readonly lexicalIdentity: SnapshotIdentity;
  readonly targetIdentity: SnapshotIdentity;
}

export interface SnapshotRegistry {
  readonly snapshotRoot: string;
  readonly unavailableSymlinks?: ReadonlyMap<string, RepositoryInspectionError>;
  exact(repositoryPath: string): SnapshotRegistryEntry | undefined;
  resolve(repositoryPath: string): SnapshotRegistryEntry | undefined;
  entries(): readonly SnapshotRegistryEntry[];
}

function invalidSnapshot(): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    "Zedbee could not inventory repository snapshot data.",
  );
}

function identity(metadata: BigIntStats): SnapshotIdentity {
  return Object.freeze({ device: metadata.dev, inode: metadata.ino });
}

function metadataKind(metadata: BigIntStats): "directory" | "file" | undefined {
  if (metadata.isDirectory()) return "directory";
  if (metadata.isFile()) return "file";
  return undefined;
}

/** Mutable working state for one registry capture. */
interface CaptureState {
  readonly snapshotRoot: string;
  readonly requestedPaths: readonly string[] | undefined;
  readonly exactEntries: Map<string, SnapshotRegistryEntry>;
  readonly absoluteEntries: Map<string, SnapshotRegistryEntry>;
  readonly capturedEntries: SnapshotRegistryEntry[];
  readonly unavailableSymlinks: Map<string, RepositoryInspectionError>;
  readonly unavailableEntries: Set<string>;
}

async function lexicalMetadataFor(
  state: CaptureState,
  absolutePath: string,
): Promise<BigIntStats | undefined> {
  try {
    return await lstat(absolutePath, { bigint: true });
  } catch (error) {
    if (
      state.requestedPaths !== undefined &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    )
      return undefined;
    throw invalidSnapshot();
  }
}

/** The failure to record for a symbolic link whose target cannot be used. */
function symlinkFailure(
  error: unknown,
  repositoryPath: string,
): RepositoryInspectionError | undefined {
  if (error instanceof RepositoryInspectionError) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(code ?? "")) return undefined;
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    "Zedbee could not resolve a symbolic link in the snapshot.",
    { path: repositoryPath, reason: "unresolved-symlink" },
  );
}

async function resolveTarget(
  state: CaptureState,
  repositoryPath: string,
  absolutePath: string,
  lexicalMetadata: BigIntStats,
): Promise<
  { readonly canonicalPath: string; readonly metadata: BigIntStats } | undefined
> {
  try {
    const canonicalPath = await realpath(absolutePath);
    if (!isContainedPath(state.snapshotRoot, canonicalPath)) {
      throw new RepositoryInspectionError(
        "UNSAFE_SNAPSHOT_PATH",
        "Zedbee refused a path outside the snapshot.",
        lexicalMetadata.isSymbolicLink()
          ? { path: repositoryPath, reason: "external-symlink" }
          : undefined,
      );
    }
    const metadata = await lstat(canonicalPath, { bigint: true });
    return { canonicalPath, metadata };
  } catch (error) {
    const linkError = lexicalMetadata.isSymbolicLink()
      ? symlinkFailure(error, repositoryPath)
      : undefined;
    if (linkError !== undefined && state.requestedPaths === undefined) {
      state.unavailableSymlinks.set(repositoryPath, linkError);
      return undefined;
    }
    if (linkError !== undefined) throw linkError;
    if (error instanceof RepositoryInspectionError) throw error;
    throw invalidSnapshot();
  }
}

async function captureChildren(
  state: CaptureState,
  repositoryPath: string,
  absolutePath: string,
): Promise<void> {
  let children;
  try {
    children = await readdir(absolutePath, { withFileTypes: true });
  } catch {
    throw invalidSnapshot();
  }
  for (const child of children.sort((left, right) =>
    compareCodeUnits(left.name, right.name),
  )) {
    if (IGNORED_DIRECTORY_SET.has(child.name)) continue;
    const childPath =
      repositoryPath === "."
        ? child.name
        : posix.join(repositoryPath, child.name);
    await captureEntry(state, childPath);
  }
}

async function captureEntry(
  state: CaptureState,
  repositoryPath: string,
): Promise<void> {
  if (state.exactEntries.has(repositoryPath)) return;
  const absolutePath =
    repositoryPath === "."
      ? state.snapshotRoot
      : resolve(state.snapshotRoot, repositoryPath);
  const lexicalMetadata = await lexicalMetadataFor(state, absolutePath);
  if (lexicalMetadata === undefined) return;
  const target = await resolveTarget(
    state,
    repositoryPath,
    absolutePath,
    lexicalMetadata,
  );
  if (target === undefined) return;
  const targetKind = metadataKind(target.metadata);
  const kind = lexicalMetadata.isSymbolicLink()
    ? "symlink"
    : metadataKind(lexicalMetadata);
  if (targetKind === undefined || kind === undefined) return;

  const entry = Object.freeze({
    repositoryPath,
    absolutePath,
    canonicalPath: target.canonicalPath,
    kind,
    targetKind,
    lexicalIdentity: identity(lexicalMetadata),
    targetIdentity: identity(target.metadata),
  });
  state.exactEntries.set(repositoryPath, entry);
  state.absoluteEntries.set(absolutePath, entry);
  state.capturedEntries.push(entry);

  if (kind === "directory" && state.requestedPaths === undefined)
    await captureChildren(state, repositoryPath, absolutePath);
}

async function captureRequestedPath(
  state: CaptureState,
  path: string,
): Promise<void> {
  if (
    path.length === 0 ||
    path.includes("\\") ||
    isAbsolute(path) ||
    /^[A-Za-z]:/u.test(path) ||
    hasEmptyOrDotSegment(path)
  )
    throw unsafePath();
  const components = path.split("/");
  for (let index = 1; index <= components.length; index += 1)
    await captureEntry(state, components.slice(0, index).join("/"));
}

function repositoryPathOf(state: CaptureState, absolutePath: string): string {
  return normalizeRepositoryPath(relative(state.snapshotRoot, absolutePath));
}

/** Capture every hop of a requested symbolic link and its ancestors. */
async function captureLinkHops(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): Promise<void> {
  // realpath collapses intermediate links. Retain each immediate hop and its
  // ancestors so retargeting any participating link is an input change.
  // Entries are deduplicated; realpath above rejects cycles before traversal.
  let destination: string;
  try {
    const parent = await realpath(dirname(entry.absolutePath));
    if (!isContainedPath(state.snapshotRoot, parent)) throw unsafePath();
    const linkPath = join(parent, basename(entry.absolutePath));
    destination = resolve(parent, await readlink(linkPath));
    if (linkPath !== entry.absolutePath)
      await captureRequestedPath(state, repositoryPathOf(state, linkPath));
  } catch {
    throw invalidSnapshot();
  }
  if (!isContainedPath(state.snapshotRoot, destination)) throw unsafePath();
  if (destination !== state.snapshotRoot)
    await captureRequestedPath(state, repositoryPathOf(state, destination));
  if (entry.canonicalPath !== state.snapshotRoot)
    await captureRequestedPath(
      state,
      repositoryPathOf(state, entry.canonicalPath),
    );
}

function pointsIntoIgnoredDirectory(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): boolean {
  return relative(state.snapshotRoot, entry.canonicalPath)
    .split(sep)
    .some((part) => IGNORED_DIRECTORY_SET.has(part));
}

function excludeSymlink(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): void {
  state.unavailableSymlinks.set(
    entry.repositoryPath,
    new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      "Zedbee could not inventory a symbolic link into an excluded directory.",
      {
        path: entry.repositoryPath,
        reason: "excluded-symlink",
        targetKind: entry.targetKind,
      },
    ),
  );
  state.unavailableEntries.add(entry.repositoryPath);
  state.exactEntries.delete(entry.repositoryPath);
  state.absoluteEntries.delete(entry.absolutePath);
}

function isRegisteredTarget(
  registered: SnapshotRegistryEntry | undefined,
  entry: SnapshotRegistryEntry,
): boolean {
  return (
    registered !== undefined &&
    registered.kind !== "symlink" &&
    registered.targetIdentity.device === entry.targetIdentity.device &&
    registered.targetIdentity.inode === entry.targetIdentity.inode
  );
}

async function checkSymlink(
  state: CaptureState,
  entry: SnapshotRegistryEntry,
): Promise<void> {
  if (state.requestedPaths !== undefined) await captureLinkHops(state, entry);
  const registeredTarget = state.absoluteEntries.get(entry.canonicalPath);
  if (
    registeredTarget === undefined &&
    state.requestedPaths === undefined &&
    pointsIntoIgnoredDirectory(state, entry)
  ) {
    excludeSymlink(state, entry);
    return;
  }
  if (!isRegisteredTarget(registeredTarget, entry)) throw invalidSnapshot();
}

function resolveRegistryEntry(
  state: CaptureState,
  repositoryPath: string,
): SnapshotRegistryEntry | undefined {
  const normalized = normalizeRepositoryPath(repositoryPath).replace(
    /^\.\//,
    "",
  );
  const exact = state.exactEntries.get(normalized);
  if (exact !== undefined) return exact;
  const components = normalized.split("/");
  for (let index = 1; index <= components.length; index += 1) {
    const failure = state.unavailableSymlinks.get(
      components.slice(0, index).join("/"),
    );
    if (failure !== undefined) throw failure;
  }
  for (let index = components.length - 1; index > 0; index -= 1) {
    const prefix = components.slice(0, index).join("/");
    const link = state.exactEntries.get(prefix);
    if (link?.kind !== "symlink" || link.targetKind !== "directory") continue;
    const suffix = components.slice(index).join("/");
    const target = state.absoluteEntries.get(
      resolve(link.canonicalPath, suffix),
    );
    if (target === undefined) return undefined;
    return Object.freeze({
      ...target,
      repositoryPath: normalized,
      absolutePath: resolve(state.snapshotRoot, normalized),
    });
  }
  return undefined;
}

export async function captureSnapshotRegistry(
  snapshotRoot: string,
  requestedPaths?: readonly string[],
): Promise<SnapshotRegistry> {
  const state: CaptureState = {
    snapshotRoot,
    requestedPaths,
    exactEntries: new Map(),
    absoluteEntries: new Map(),
    capturedEntries: [],
    unavailableSymlinks: new Map(),
    unavailableEntries: new Set(),
  };
  await captureEntry(state, ".");
  for (const path of requestedPaths ?? [])
    await captureRequestedPath(state, path);
  // captureLinkHops can append entries; this loop must visit them too.
  for (const entry of state.capturedEntries) {
    if (entry.kind === "symlink") await checkSymlink(state, entry);
  }
  const frozenEntries = Object.freeze(
    state.capturedEntries.filter(
      (entry) => !state.unavailableEntries.has(entry.repositoryPath),
    ),
  );

  return Object.freeze({
    snapshotRoot,
    unavailableSymlinks: state.unavailableSymlinks,
    exact: (repositoryPath: string) =>
      state.exactEntries.get(normalizeRepositoryPath(repositoryPath)),
    resolve: (repositoryPath: string) =>
      resolveRegistryEntry(state, repositoryPath),
    entries: () => frozenEntries,
  });
}

export function identitiesMatch(
  metadata: BigIntStats,
  expected: SnapshotIdentity,
): boolean {
  return metadata.dev === expected.device && metadata.ino === expected.inode;
}
