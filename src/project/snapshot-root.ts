import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isContainedPath } from "../shared/repository-path.js";
import { unreadablePath } from "./open-contained-file.js";
import { unsafePath } from "./paths.js";
import { RepositoryInspectionError } from "./types.js";

export async function canonicalizeSnapshotRoot(
  snapshotRoot: string,
): Promise<string> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(resolve(snapshotRoot));
    if (!(await lstat(canonicalRoot)).isDirectory()) {
      throw new Error("not a directory");
    }
  } catch {
    throw new RepositoryInspectionError(
      "UNSAFE_SNAPSHOT_PATH",
      "Zedbee could not access the repository snapshot.",
    );
  }
  return canonicalRoot;
}

function resolveLexicalPath(
  snapshotRoot: string,
  repositoryPath: string,
): string {
  const candidate = resolve(snapshotRoot, repositoryPath);
  if (isAbsolute(repositoryPath) || !isContainedPath(snapshotRoot, candidate)) {
    throw unsafePath();
  }
  return candidate;
}

export async function resolveContainedRealPath(
  snapshotRoot: string,
  repositoryPath: string,
): Promise<string> {
  const candidate = resolveLexicalPath(snapshotRoot, repositoryPath);
  let canonicalPath: string;
  try {
    canonicalPath = await realpath(candidate);
  } catch {
    throw unreadablePath(repositoryPath);
  }
  if (!isContainedPath(snapshotRoot, canonicalPath)) {
    throw unsafePath();
  }
  return canonicalPath;
}
