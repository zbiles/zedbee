import { isFileNotFound } from "../../shared/path-errors.js";
import { lstat, readFile } from "node:fs/promises";
import { invalidSelection } from "./index-baseline.js";

export interface IndexState {
  readonly bytes: Buffer;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtime: bigint;
  readonly modifiedAt: Date;
  readonly ctime: bigint;
}

/** The index file's bytes and identity, or undefined before the first commit. */
export async function indexState(
  path: string,
): Promise<IndexState | undefined> {
  let before;
  try {
    before = await lstat(path, { bigint: true });
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
  // Once an index was observed, disappearance is a capture failure, not the
  // legitimate initial-commit/no-index case.
  if (!before.isFile() || before.isSymbolicLink()) return invalidSelection();
  const bytes = await readFile(path);
  const after = await lstat(path, { bigint: true });
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    return invalidSelection();
  return {
    bytes,
    dev: after.dev,
    ino: after.ino,
    mtime: after.mtimeNs,
    modifiedAt: after.mtime,
    ctime: after.ctimeNs,
  };
}

export function sameIndexState(
  before: IndexState | undefined,
  after: IndexState | undefined,
): boolean {
  if (before === undefined || after === undefined) return before === after;
  return (
    before.bytes.equals(after.bytes) &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mtime === after.mtime &&
    before.ctime === after.ctime
  );
}
