import { LIMITS } from "../settings/limits.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { openWithoutFollowing } from "../project/open-contained-file.js";
import { readBoundedBytes } from "../project/read-contained-bytes.js";
import {
  isContainedPath,
  normalizeRepositoryRelativePath,
} from "../shared/repository-path.js";

export interface WorkingFileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

interface DirectoryState {
  readonly path: string;
  readonly identity: WorkingFileIdentity;
}

interface TargetState {
  readonly path: string;
  readonly mode: number;
  readonly identity: WorkingFileIdentity;
  readonly ancestors: readonly DirectoryState[];
}

export class CommittedWriteError extends Error {
  readonly file: string;

  constructor(file: string) {
    super("Zedbee replaced the working file but could not sync its directory.");
    this.name = "CommittedWriteError";
    this.file = file;
    Object.freeze(this);
  }
}

export interface WriteWorkingFileDependencies {
  write?(handle: FileHandle, source: string): Promise<void>;
  chmodTemporary?(handle: FileHandle, mode: number): Promise<void>;
  syncTemporary?(handle: FileHandle): Promise<void>;
  syncDirectory?(directory: string): Promise<void>;
}

export interface WriteWorkingFileRequest {
  readonly repositoryRoot: string;
  readonly file: string;
  readonly source: string;
  readonly expectedIdentity?: WorkingFileIdentity;
  readonly expectedSha256?: string;
  readonly signal?: AbortSignal;
  readonly dependencies?: WriteWorkingFileDependencies;
}
const activeTargets = new Set<string>();

function unsafePath(): Error {
  return new Error("Zedbee refused an unsafe working-file path.");
}

function changedFile(): Error {
  return new Error("Zedbee refused a changed working file.");
}

function duplicateTarget(): Error {
  return new Error("Zedbee refused a duplicate in-flight working-file target.");
}

/** The sha256 that working-file previews record and writes re-check. */
export function workingFileDigest(source: Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

function identity(state: { dev: bigint; ino: bigint }): WorkingFileIdentity {
  return { device: state.dev, inode: state.ino };
}

function sameIdentity(
  left: WorkingFileIdentity,
  right: WorkingFileIdentity,
): boolean {
  return left.device === right.device && left.inode === right.inode;
}

async function directoryState(path: string): Promise<DirectoryState> {
  let state;
  try {
    state = await lstat(path, { bigint: true });
  } catch {
    throw unsafePath();
  }
  if (state.isSymbolicLink() || !state.isDirectory()) throw unsafePath();
  return { path, identity: identity(state) };
}

async function validateAncestors(
  ancestors: readonly DirectoryState[],
): Promise<void> {
  for (const ancestor of ancestors) {
    const state = await directoryState(ancestor.path);
    if (!sameIdentity(state.identity, ancestor.identity)) throw changedFile();
  }
}

function normalizedTarget(
  repositoryRoot: string,
  file: string,
): {
  readonly root: string;
  readonly normalized: string;
  readonly target: string;
} {
  let normalized: string;
  try {
    normalized = normalizeRepositoryRelativePath(file);
  } catch {
    throw unsafePath();
  }
  const root = resolve(repositoryRoot);
  const target = resolve(root, normalized);
  if (!isContainedPath(root, target)) throw unsafePath();
  return { root, normalized, target };
}

function ancestorPaths(root: string, normalized: string): string[] {
  const paths = [root];
  let current = root;
  for (const ancestor of normalized.split("/").slice(0, -1)) {
    current = resolve(current, ancestor);
    paths.push(current);
  }
  return paths;
}

function requireSameAncestors(
  expected: readonly DirectoryState[],
  actual: readonly DirectoryState[],
): void {
  if (expected.length !== actual.length) throw changedFile();
  for (const [index, ancestor] of actual.entries()) {
    const expectedAncestor = expected[index];
    if (
      expectedAncestor === undefined ||
      expectedAncestor.path !== ancestor.path ||
      !sameIdentity(expectedAncestor.identity, ancestor.identity)
    ) {
      throw changedFile();
    }
  }
}

async function regularFileState(target: string): Promise<BigIntStats> {
  let state;
  try {
    state = await lstat(target, { bigint: true });
  } catch {
    throw unsafePath();
  }
  if (state.isSymbolicLink() || !state.isFile()) throw unsafePath();
  return state;
}

async function validateTarget(
  repositoryRoot: string,
  file: string,
  expectedIdentity: WorkingFileIdentity | undefined,
  expectedAncestors: readonly DirectoryState[] | undefined,
): Promise<TargetState> {
  const { root, normalized, target } = normalizedTarget(repositoryRoot, file);
  const ancestors: DirectoryState[] = [];
  for (const path of ancestorPaths(root, normalized)) {
    ancestors.push(await directoryState(path));
  }
  if (expectedAncestors !== undefined) {
    requireSameAncestors(expectedAncestors, ancestors);
  }
  const state = await regularFileState(target);
  const targetIdentity = identity(state);
  if (
    expectedIdentity !== undefined &&
    !sameIdentity(targetIdentity, expectedIdentity)
  ) {
    throw changedFile();
  }
  return {
    path: target,
    mode: Number(state.mode & 0o777n),
    identity: targetIdentity,
    ancestors: Object.freeze(ancestors),
  };
}

async function readWorkingBytes(
  target: TargetState,
  file: string,
): Promise<Buffer> {
  const handle = await openWithoutFollowing(target.path);
  try {
    const state = await handle.stat({ bigint: true });
    if (!state.isFile() || !sameIdentity(identity(state), target.identity))
      throw changedFile();
    if (state.size > BigInt(LIMITS.fixes.fileBytes)) throw changedFile();
    const bytes = await readBoundedBytes(handle, file, LIMITS.fixes.fileBytes);
    await validateAncestors(target.ancestors);
    const current = await lstat(target.path, { bigint: true });
    if (
      !current.isFile() ||
      !sameIdentity(identity(current), target.identity) ||
      Number(current.mode & 0o777n) !== target.mode
    )
      throw changedFile();
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function observeWorkingFile(
  repositoryRoot: string,
  file: string,
): Promise<{ bytes: Buffer; identity: WorkingFileIdentity }> {
  const target = await validateTarget(
    repositoryRoot,
    file,
    undefined,
    undefined,
  );
  return {
    bytes: await readWorkingBytes(target, file),
    identity: target.identity,
  };
}

async function validatedTemporary(
  temporary: string,
  expectedIdentity: WorkingFileIdentity,
  ancestors: readonly DirectoryState[],
): Promise<void> {
  await validateAncestors(ancestors);
  let state;
  try {
    state = await lstat(temporary, { bigint: true });
  } catch {
    throw unsafePath();
  }
  if (
    state.isSymbolicLink() ||
    !state.isFile() ||
    !sameIdentity(identity(state), expectedIdentity)
  ) {
    throw unsafePath();
  }
}

async function cleanupTemporary(
  temporary: string,
  temporaryIdentity: WorkingFileIdentity | undefined,
  ancestors: readonly DirectoryState[],
): Promise<void> {
  if (temporaryIdentity === undefined) return;
  try {
    await validatedTemporary(temporary, temporaryIdentity, ancestors);
    await unlink(temporary);
  } catch {
    // A changed ancestor or temporary path is intentionally left alone.
  }
}

async function verifyOpenedDirectory(
  handle: FileHandle,
  target: TargetState,
): Promise<void> {
  const openedDirectory = await handle.stat({ bigint: true });
  const expectedDirectory = target.ancestors.at(-1);
  if (
    expectedDirectory === undefined ||
    !openedDirectory.isDirectory() ||
    !sameIdentity(identity(openedDirectory), expectedDirectory.identity)
  ) {
    throw changedFile();
  }
  await validateAncestors(target.ancestors);
}

async function writeTemporary(
  handle: FileHandle,
  request: WriteWorkingFileRequest,
  mode: number,
): Promise<void> {
  const dependencies = request.dependencies;
  if (dependencies?.write === undefined) {
    await handle.writeFile(request.source, "utf8");
  } else {
    await dependencies.write(handle, request.source);
  }
  if (dependencies?.chmodTemporary === undefined) {
    await handle.chmod(mode);
  } else {
    await dependencies.chmodTemporary(handle, mode);
  }
  if (dependencies?.syncTemporary === undefined) {
    await handle.sync();
  } else {
    await dependencies.syncTemporary(handle);
  }
}

async function verifyTargetUnchanged(
  request: WriteWorkingFileRequest,
  target: TargetState,
): Promise<void> {
  const current = await validateTarget(
    request.repositoryRoot,
    request.file,
    request.expectedIdentity ?? target.identity,
    target.ancestors,
  );
  if (current.mode !== target.mode) throw changedFile();
  if (
    request.expectedSha256 !== undefined &&
    workingFileDigest(await readWorkingBytes(current, request.file)) !==
      request.expectedSha256
  ) {
    throw changedFile();
  }
}

async function syncReplacedDirectory(
  request: WriteWorkingFileRequest,
  directory: string,
  directoryHandle: FileHandle,
): Promise<void> {
  if (process.platform === "win32") return;
  try {
    if (request.dependencies?.syncDirectory === undefined) {
      await directoryHandle.sync();
    } else {
      await request.dependencies.syncDirectory(directory);
    }
  } catch {
    throw new CommittedWriteError(request.file);
  }
}

/** Replaces one existing regular working file with a synced same-directory file. */
export async function writeWorkingFile(
  request: WriteWorkingFileRequest,
): Promise<void> {
  request.signal?.throwIfAborted();
  if (typeof request.source !== "string") {
    throw new TypeError("Expected source");
  }
  const target = await validateTarget(
    request.repositoryRoot,
    request.file,
    request.expectedIdentity,
    undefined,
  );
  if (activeTargets.has(target.path)) throw duplicateTarget();
  activeTargets.add(target.path);
  const directory = dirname(target.path);
  const temporary = resolve(directory, `.zedbee-${randomUUID()}.tmp`);
  let directoryHandle: FileHandle | undefined;
  let temporaryHandle: FileHandle | undefined;
  let temporaryIdentity: WorkingFileIdentity | undefined;
  let renamed = false;
  try {
    directoryHandle = await open(directory, constants.O_RDONLY);
    await verifyOpenedDirectory(directoryHandle, target);
    temporaryHandle = await open(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      target.mode,
    );
    temporaryIdentity = identity(await temporaryHandle.stat({ bigint: true }));
    await writeTemporary(temporaryHandle, request, target.mode);
    await verifyTargetUnchanged(request, target);
    await validatedTemporary(temporary, temporaryIdentity, target.ancestors);
    request.signal?.throwIfAborted();
    await rename(temporary, target.path);
    renamed = true;
    await syncReplacedDirectory(request, directory, directoryHandle);
  } finally {
    await temporaryHandle?.close().catch(() => undefined);
    await directoryHandle?.close().catch(() => undefined);
    if (!renamed) {
      await cleanupTemporary(temporary, temporaryIdentity, target.ancestors);
    }
    activeTargets.delete(target.path);
  }
}
