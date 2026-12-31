import { hasIdentity } from "./file-identity.js";
import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import { InvalidUtf8Error } from "../../shared/utf8.js";
import { unsafePath } from "./unsafe-path.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";
import { RepositoryInspectionError } from "./inspection-error.js";

export interface ContainedFileReadHooks {
  afterCanonicalize?(context: {
    readonly canonicalPath: string;
  }): Promise<void> | void;
  beforeOpen?(context: {
    readonly canonicalPath: string;
  }): Promise<void> | void;
  afterOpen?(context: { readonly canonicalPath: string }): Promise<void> | void;
}

export class ContainedFileSizeError extends Error {
  readonly code = "FILE_SIZE_LIMIT_EXCEEDED";
  readonly path: string;
  readonly maxBytes: number;

  constructor(repositoryPath: string, maxBytes: number) {
    super("Zedbee refused to read a file that exceeds its size limit.");
    this.name = "ContainedFileSizeError";
    this.path = normalizeRepositoryPath(repositoryPath);
    this.maxBytes = maxBytes;
    Object.freeze(this);
  }
}

const NO_FOLLOW_UNSUPPORTED_CODES = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
]);

export function unreadablePath(
  repositoryPath: string,
): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    `Zedbee could not read ${normalizeRepositoryPath(repositoryPath)} from the snapshot.`,
  );
}

export async function openWithoutFollowing(
  canonicalPath: string,
): Promise<FileHandle> {
  const noFollow = constants.O_NOFOLLOW;
  if (
    typeof noFollow !== "number" ||
    noFollow === 0 ||
    process.platform === "win32"
  ) {
    return open(canonicalPath, constants.O_RDONLY);
  }

  try {
    return await open(canonicalPath, constants.O_RDONLY | noFollow);
  } catch (error) {
    if (
      NO_FOLLOW_UNSUPPORTED_CODES.has(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    ) {
      return open(canonicalPath, constants.O_RDONLY);
    }
    throw error;
  }
}

async function assertAncestorsUnchanged(
  registry: SnapshotRegistry,
  repositoryPath: string,
): Promise<void> {
  const components = normalizeRepositoryPath(repositoryPath).split("/");
  const ancestors = [
    ".",
    ...components.map((_, index) => components.slice(0, index + 1).join("/")),
  ];
  const checks = await Promise.allSettled(
    ancestors.map(async (ancestor) => {
      const registeredAncestor = registry.resolve(ancestor);
      if (registeredAncestor === undefined) {
        throw unsafePath();
      }
      const currentIdentity = await lstat(
        ancestor === "."
          ? registry.snapshotRoot
          : resolve(registry.snapshotRoot, ancestor),
        { bigint: true },
      );
      if (!hasIdentity(currentIdentity, registeredAncestor.lexicalIdentity)) {
        throw unsafePath();
      }
    }),
  );
  for (const check of checks) {
    if (check.status === "rejected") {
      throw check.reason;
    }
  }
}

export async function withValidatedContainedFile<T>(
  registry: SnapshotRegistry,
  repositoryPath: string,
  hooks: ContainedFileReadHooks,
  use: (handle: FileHandle, size: bigint) => Promise<T>,
): Promise<T> {
  const registeredTarget = registry.resolve(repositoryPath);
  if (registeredTarget?.targetKind !== "file") {
    throw unreadablePath(repositoryPath);
  }
  const canonicalPath = registeredTarget.canonicalPath;
  await hooks.afterCanonicalize?.({ canonicalPath });
  await hooks.beforeOpen?.({ canonicalPath });

  let handle: FileHandle;
  try {
    handle = await openWithoutFollowing(canonicalPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw unsafePath();
    }
    throw unreadablePath(repositoryPath);
  }

  try {
    await hooks.afterOpen?.({ canonicalPath });
    const openedIdentity = await handle.stat({ bigint: true });
    if (
      !openedIdentity.isFile() ||
      !hasIdentity(openedIdentity, registeredTarget.targetIdentity)
    ) {
      throw unsafePath();
    }
    await assertAncestorsUnchanged(registry, repositoryPath);
    const currentCanonicalPath = await realpath(
      resolve(registry.snapshotRoot, repositoryPath),
    );
    if (currentCanonicalPath !== registeredTarget.canonicalPath) {
      throw unsafePath();
    }
    return await use(handle, openedIdentity.size);
  } catch (error) {
    if (
      error instanceof RepositoryInspectionError ||
      error instanceof ContainedFileSizeError ||
      error instanceof InvalidUtf8Error
    ) {
      throw error;
    }
    throw unreadablePath(repositoryPath);
  } finally {
    await handle.close().catch(() => undefined);
  }
}
