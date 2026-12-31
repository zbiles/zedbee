import { isFileNotFound } from "../../../shared/path-errors.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { realpath, stat } from "node:fs/promises";
import { MANAGED_SOURCE_PATH } from "../../../core/project/source-paths.js";
import { isAbsolute, resolve } from "node:path";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
} from "../../../shared/repository-path.js";
import { capturedSourceInput } from "../../../core/project/source-capture.js";

const windowsDrivePath = /^[A-Za-z]:/u;

function invalidInspectorPath(path: string): Error {
  return new Error(`Invalid inspector source path: ${JSON.stringify(path)}`);
}

async function assertInspectorPath(
  cwd: string,
  path: string,
  canonicalRoot: () => Promise<string>,
): Promise<void> {
  const segments = path.split("/");
  const target = resolve(cwd, ...segments);
  if (
    path.length === 0 ||
    path.includes("\\") ||
    isAbsolute(path) ||
    windowsDrivePath.test(path) ||
    hasEmptyOrDotSegment(path) ||
    !isContainedPath(cwd, target) ||
    !MANAGED_SOURCE_PATH.test(path)
  ) {
    throw invalidInspectorPath(path);
  }

  const captured = capturedSourceInput(cwd, path);
  if (captured !== undefined) {
    if (captured.entry !== undefined && captured.entry.targetKind !== "file") {
      throw invalidInspectorPath(path);
    }
    return;
  }
  try {
    const [root, canonicalTarget] = await Promise.all([
      canonicalRoot(),
      realpath(target),
    ]);
    if (!isContainedPath(root, canonicalTarget)) {
      throw invalidInspectorPath(path);
    }
    const targetStats = await stat(canonicalTarget);
    if (!targetStats.isFile()) {
      throw invalidInspectorPath(path);
    }
  } catch (error) {
    if (!isFileNotFound(error)) throw error;
  }
}

/** Checks paths in parallel batches; the earliest bad path decides the error. */
export async function assertInspectorPaths(
  cwd: string,
  paths: readonly string[],
): Promise<void> {
  let rootPromise: Promise<string> | undefined;
  const canonicalRoot = (): Promise<string> => (rootPromise ??= realpath(cwd));
  for (
    let start = 0;
    start < paths.length;
    start += LIMITS.concurrency.fileReads
  ) {
    const settled = await Promise.allSettled(
      paths
        .slice(start, start + LIMITS.concurrency.fileReads)
        .map((path) => assertInspectorPath(cwd, path, canonicalRoot)),
    );
    for (const result of settled)
      if (result.status === "rejected") throw result.reason;
  }
}
