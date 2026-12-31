import { type FileIdentity, fileIdentity } from "./file-identity.js";
import { isFileNotFound } from "../../shared/path-errors.js";
import type { BigIntStats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, posix, resolve } from "node:path";
import { compareCodeUnits } from "../../shared/compare.js";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
} from "../../shared/repository-path.js";
import { LIMITS } from "../../shared/settings/limits.js";
import { unsafePath } from "./unsafe-path.js";
import type { SnapshotRegistryEntry } from "./snapshot-registry.js";
import { RepositoryInspectionError } from "./inspection-error.js";

export function invalidSnapshot(): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    "Zedbee could not inventory repository snapshot data.",
  );
}

function identity(metadata: BigIntStats): FileIdentity {
  return Object.freeze(fileIdentity(metadata));
}

function metadataKind(metadata: BigIntStats): "directory" | "file" | undefined {
  if (metadata.isDirectory()) return "directory";
  if (metadata.isFile()) return "file";
  return undefined;
}

/** Mutable working state for one registry capture. */
export interface CaptureState {
  readonly snapshotRoot: string;
  readonly requestedPaths: readonly string[] | undefined;
  readonly skippedDirectories: ReadonlySet<string>;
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
    if (state.requestedPaths !== undefined && isFileNotFound(error))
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

interface ResolvedTarget {
  readonly canonicalPath: string;
  readonly metadata: BigIntStats;
}

async function resolveTarget(
  state: CaptureState,
  repositoryPath: string,
  absolutePath: string,
  lexicalMetadata: BigIntStats,
): Promise<ResolvedTarget | undefined> {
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

/** The real path of an entry whose parent folder is known not to be a link. */
function targetBelow(
  parent: SnapshotRegistryEntry | undefined,
  name: string,
  metadata: BigIntStats,
): ResolvedTarget | undefined {
  return parent?.kind === "directory" && !metadata.isSymbolicLink()
    ? { canonicalPath: resolve(parent.canonicalPath, name), metadata }
    : undefined;
}

/** Captures one listed child, without asking the disk for its path again. */
async function captureChild(
  state: CaptureState,
  child: {
    readonly repositoryPath: string;
    readonly name: string;
    readonly metadata: BigIntStats;
  },
): Promise<void> {
  const { repositoryPath: parentPath, name, metadata } = child;
  const repositoryPath =
    parentPath === "." ? name : posix.join(parentPath, name);
  const target = targetBelow(
    state.exactEntries.get(parentPath),
    name,
    metadata,
  );
  if (target === undefined) await captureEntry(state, repositoryPath);
  else await registerEntry(state, repositoryPath, metadata, target);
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
  const names = children
    .map(({ name }) => name)
    .filter((name) => !state.skippedDirectories.has(name))
    .sort(compareCodeUnits);
  for (
    let start = 0;
    start < names.length;
    start += LIMITS.concurrency.metadataReads
  ) {
    const batch = await Promise.all(
      names
        .slice(start, start + LIMITS.concurrency.metadataReads)
        .map(async (name) => ({
          name,
          metadata: await lexicalMetadataFor(
            state,
            resolve(absolutePath, name),
          ),
        })),
    );
    for (const { name, metadata } of batch)
      if (metadata !== undefined)
        await captureChild(state, { repositoryPath, name, metadata });
  }
}

export async function captureEntry(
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
  if (target !== undefined)
    await registerEntry(state, repositoryPath, lexicalMetadata, target);
}

async function registerEntry(
  state: CaptureState,
  repositoryPath: string,
  lexicalMetadata: BigIntStats,
  target: ResolvedTarget,
): Promise<void> {
  const absolutePath = resolve(state.snapshotRoot, repositoryPath);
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

export async function captureRequestedPath(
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
