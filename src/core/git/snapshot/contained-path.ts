import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
} from "../../../shared/repository-path.js";
import { SnapshotError } from "./path.js";

export function invalidSelectedPath(): never {
  throw new SnapshotError(
    "INVALID_INDEX_PATH",
    "Zedbee refused an invalid selected repository path.",
  );
}

export function containedPath(
  root: string,
  repositoryPath: string,
): string | undefined {
  if (
    repositoryPath === "" ||
    repositoryPath.includes("\uFFFD") ||
    isAbsolute(repositoryPath)
  ) {
    return undefined;
  }
  if (hasEmptyOrDotSegment(repositoryPath)) {
    return undefined;
  }
  const candidate = resolve(root, repositoryPath);
  if (relative(root, candidate) === "" || !isContainedPath(root, candidate)) {
    return undefined;
  }
  return candidate;
}

export async function verifyDirectory(path: string): Promise<void> {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new SnapshotError(
      "INVALID_TEMP_PATH",
      "Zedbee refused an unsafe temporary snapshot directory.",
    );
  }
  if ((await realpath(path)) !== path) {
    throw new SnapshotError(
      "INVALID_TEMP_PATH",
      "Zedbee refused a temporary snapshot directory whose identity changed.",
    );
  }
}
