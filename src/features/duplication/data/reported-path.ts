import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, posix, resolve } from "node:path";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";

function portableRelative(from: string, to: string): string {
  return relativeRepositoryPath(from, to);
}

/** The source file that is the same inode as `name`, if any. */
function sameInodeSource(
  name: string,
  snapshotRoot: string,
  sourceFiles: readonly string[],
): string | undefined {
  try {
    const reportedMetadata = statSync(name);
    const reportedBasename = basename(name).toLowerCase();
    for (const sourceFile of sourceFiles) {
      if (posix.basename(sourceFile).toLowerCase() !== reportedBasename) {
        continue;
      }
      const sourceMetadata = statSync(resolve(snapshotRoot, sourceFile));
      if (
        reportedMetadata.ino !== 0 &&
        reportedMetadata.dev === sourceMetadata.dev &&
        reportedMetadata.ino === sourceMetadata.ino
      ) {
        return sourceFile;
      }
    }
  } catch {
    // Invalid or missing paths still fail with the original boundary error.
  }
  return undefined;
}

function absoluteReportedPath(
  name: string,
  snapshotRoot: string,
  sourceFiles: readonly string[],
): string {
  try {
    return normalizeRepositoryRelativePath(
      portableRelative(snapshotRoot, name),
    );
  } catch (directError) {
    try {
      return normalizeRepositoryRelativePath(
        portableRelative(realpathSync(snapshotRoot), realpathSync(name)),
      );
    } catch {
      const sourceFile = sameInodeSource(name, snapshotRoot, sourceFiles);
      if (sourceFile !== undefined) return sourceFile;
      throw directError;
    }
  }
}

function workspaceReportedPath(
  name: string,
  workspaceRoot: string,
  sourceFiles: readonly string[],
): string {
  const workspaceRelative = normalizeRepositoryRelativePath(
    name.replaceAll("\\", "/"),
  );
  const direct = normalizeRepositoryRelativePath(
    workspaceRoot === "."
      ? workspaceRelative
      : posix.join(workspaceRoot, workspaceRelative),
  );
  if (sourceFiles.includes(direct)) return direct;
  const matches = sourceFiles.filter(
    (file) =>
      file === workspaceRelative || file.endsWith(`/${workspaceRelative}`),
  );
  return matches.length === 1 ? matches[0]! : direct;
}

/** Where a jscpd report was produced, and the only files it may name. */
export interface ReportSource {
  readonly snapshotRoot: string;
  readonly workspaceRoot: string;
  readonly sourceFiles?: readonly string[];
}

export function reportedPath(name: unknown, source: ReportSource): string {
  const { snapshotRoot, workspaceRoot, sourceFiles = [] } = source;
  if (typeof name !== "string" || name.length === 0) {
    throw new TypeError("Expected a jscpd fragment path");
  }
  return isAbsolute(name)
    ? absoluteReportedPath(name, snapshotRoot, sourceFiles)
    : workspaceReportedPath(name, workspaceRoot, sourceFiles);
}
