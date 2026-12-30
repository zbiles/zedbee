import type { BigIntStats } from "node:fs";
import { basename, join, relative } from "node:path";
import { isContainedPath } from "../../../shared/repository-path.js";
import { chmod, lstat, mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";

export const MANAGED_CONFIG_PREFIX = "zedbee-managed-config-";
export const MANAGED_OUTPUT_PREFIX = "zedbee-managed-output-";
export const MANAGED_CONFIG_NAME = /^[a-z0-9][a-z0-9-]*$/u;

export class ManagedConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedConfigError";
  }
}

export interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

export function fileIdentity(metadata: {
  dev: bigint;
  ino: bigint;
}): FileIdentity {
  return { device: metadata.dev, inode: metadata.ino };
}

export function hasIdentity(
  metadata: { dev: bigint; ino: bigint },
  expected: FileIdentity,
): boolean {
  return metadata.dev === expected.device && metadata.ino === expected.inode;
}

export function isUnchangedDirectory(
  metadata: BigIntStats,
  expected: FileIdentity,
): boolean {
  return (
    !metadata.isSymbolicLink() &&
    metadata.isDirectory() &&
    hasIdentity(metadata, expected)
  );
}

function isContainedBy(parent: string, child: string): boolean {
  return relative(parent, child) !== "" && isContainedPath(parent, child);
}

export async function validateManagedDirectory(path: string): Promise<string> {
  const canonicalTempRoot = await realpath(tmpdir());
  const metadata = await lstat(path);
  const canonicalPath = await realpath(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    !isContainedBy(canonicalTempRoot, canonicalPath) ||
    (!basename(canonicalPath).startsWith(MANAGED_CONFIG_PREFIX) &&
      !basename(canonicalPath).startsWith(MANAGED_OUTPUT_PREFIX))
  ) {
    throw new ManagedConfigError(
      "Zedbee refused to use a managed config path outside its private temporary directory.",
    );
  }
  return canonicalPath;
}

export async function createPrivateTemporaryDirectory(
  prefix: string,
): Promise<{ readonly path: string; readonly identity: FileIdentity }> {
  const canonicalTempRoot = await realpath(tmpdir());
  const temporaryDirectory = await mkdtemp(join(canonicalTempRoot, prefix));
  try {
    await chmod(temporaryDirectory, 0o700);
    const path = await validateManagedDirectory(temporaryDirectory);
    const identity = fileIdentity(await lstat(path, { bigint: true }));
    return { path, identity };
  } catch (error) {
    await rmdir(temporaryDirectory);
    throw error;
  }
}
