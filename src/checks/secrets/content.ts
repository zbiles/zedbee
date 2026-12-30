import { LIMITS } from "../../settings/limits.js";
import { InvalidUtf8Error } from "../../shared/utf8.js";
import { RepositoryInspectionError } from "../../project/types.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { selectedChangedPaths } from "../project/changed-file-paths.js";
import type { CheckRunContext } from "../contract/adapter.js";
import type { UnsupportedIndexEntry } from "../../git/snapshot/pair.js";
import { ContainedFileSizeError } from "../../project/open-contained-file.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "../../project/ignored-directories.js";
import { type SnapshotRegistry } from "../../project/snapshot-registry.js";
import { capturedSourceRegistry } from "../../project/source-capture.js";
import type { ChangedFile } from "../../git/change-set.js";

export type SecretContentErrorCode =
  "SECRET_FILE_INVALID_UTF8" | "SECRET_FILE_TOO_LARGE" | "SECRET_FILE_UNSAFE";

export class SecretContentError extends Error {
  readonly code: SecretContentErrorCode;
  readonly path: string;
  readonly remediation: string;

  constructor(options: {
    readonly code: SecretContentErrorCode;
    readonly message: string;
    readonly path: string;
    readonly remediation: string;
  }) {
    super(options.message);
    this.name = "SecretContentError";
    this.code = options.code;
    this.path = normalizeRepositoryRelativePath(options.path);
    this.remediation = options.remediation;
    Object.freeze(this);
  }
}

export interface SecretTextSource {
  readonly content: string;
  readonly reportPath: string;
  readonly identityPath: string;
}

export interface SecretSourcePair {
  readonly baseline?: SecretTextSource;
  readonly target?: SecretTextSource;
}

function unsafeSecretFile(path: string): SecretContentError {
  return new SecretContentError({
    code: "SECRET_FILE_UNSAFE",
    message: "Secret analysis only scans regular files in the selected target.",
    path,
    remediation:
      "Provide a regular file at this path or remove it from the selected target, then retry.",
  });
}

async function readTextSource(
  registry: SnapshotRegistry,
  repositoryPath: string,
  identityPath: string,
  binary: boolean,
): Promise<SecretTextSource | undefined> {
  // A selected input is not permission to widen this consumer's inventory.
  const excluded = hasIgnoredDirectorySegment(repositoryPath);
  let entry;
  try {
    entry = excluded ? undefined : registry.resolve(repositoryPath);
  } catch {
    throw unsafeSecretFile(repositoryPath);
  }
  if (entry === undefined) {
    throw new SecretContentError({
      code: "SECRET_FILE_UNSAFE",
      message: "A changed file could not be read from the required snapshot.",
      path: repositoryPath,
      remediation:
        "Refresh the selected target snapshot and retry the scan. If it persists, run zedbee doctor.",
    });
  }
  if (entry.kind === "symlink" || entry.targetKind !== "file") {
    throw unsafeSecretFile(repositoryPath);
  }
  // Git classifies the complete blob while materializing each snapshot. Use
  // that result before the text size limit, including binary baselines and
  // files too large for the optional immutable source capture.
  if (binary) return undefined;
  let content: string;
  try {
    content = await readContainedFile(registry, repositoryPath, {
      maxBytes: LIMITS.secrets.fileBytes,
      requireValidUtf8: true,
    });
  } catch (error) {
    if (error instanceof InvalidUtf8Error) {
      throw new SecretContentError({
        code: "SECRET_FILE_INVALID_UTF8",
        message:
          "A changed file is not valid UTF-8 and cannot be scanned safely.",
        path: repositoryPath,
        remediation:
          "Convert the selected target file to valid UTF-8 text and retry.",
      });
    }
    if (!(error instanceof ContainedFileSizeError)) throw error;
    throw new SecretContentError({
      code: "SECRET_FILE_TOO_LARGE",
      message: "A changed text file exceeds the 1 MiB secrets-scanning limit.",
      path: repositoryPath,
      remediation:
        "Reduce this text file to at most 1 MiB, or intentionally exclude its path from the secrets check with pathExclusions, then retry.",
    });
  }
  if (content.includes("\u0000")) return undefined;
  return Object.freeze({ content, reportPath: repositoryPath, identityPath });
}

function baselinePathFor(
  file: ChangedFile,
  baselinePaths: ReadonlySet<string>,
): string | undefined {
  const path = file.previousPath ?? file.path;
  return file.status === "added" || !baselinePaths.has(path) ? undefined : path;
}

export async function collectSecretSourcePairs(
  context: CheckRunContext,
): Promise<readonly SecretSourcePair[]> {
  const targetPaths = selectedChangedPaths(context, "secrets", "target");
  const baselinePaths = selectedChangedPaths(context, "secrets", "baseline");
  const changed = [...context.changeSet.files.values()]
    .filter(({ path, status }) => status !== "deleted" && targetPaths.has(path))
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const pairs: SecretSourcePair[] = [];
  const binaryPaths = (entries: readonly UnsupportedIndexEntry[]) =>
    new Set(
      entries
        .filter((entry) => entry.kind === "binary")
        .map(({ path }) => path),
    );
  const baselineBinaryPaths = binaryPaths(
    context.snapshots?.baselineUnsupportedEntries ?? [],
  );
  const targetBinaryPaths = binaryPaths(
    context.snapshots?.unsupportedEntries ?? [],
  );
  const liveRegistries = new Map<string, Promise<SnapshotRegistry>>();
  const requiredPaths = new Map<string, Set<string>>();
  for (const file of changed) {
    const add = (root: string, path: string) => {
      let paths = requiredPaths.get(root);
      if (paths === undefined) {
        paths = new Set();
        requiredPaths.set(root, paths);
      }
      paths.add(path);
    };
    add(context.targetInspection.snapshotRoot, file.path);
    const baselinePath = baselinePathFor(file, baselinePaths);
    if (baselinePath !== undefined)
      add(context.baselineInspection.snapshotRoot, baselinePath);
  }
  const readSelected = async (
    root: string,
    path: string,
    identity: string,
    binary: boolean,
  ) => {
    let registry = capturedSourceRegistry(root, [path]);
    if (registry === undefined) {
      let pending = liveRegistries.get(root);
      if (pending === undefined) {
        const paths = [...(requiredPaths.get(root) ?? [])];
        pending = captureSnapshotRegistry(root, paths).catch(
          (error: unknown) => {
            const failed =
              error instanceof RepositoryInspectionError &&
              error.path !== undefined &&
              paths.includes(error.path)
                ? error.path
                : path;
            throw unsafeSecretFile(failed);
          },
        );
        liveRegistries.set(root, pending);
      }
      registry = await pending;
    }
    return readTextSource(registry, path, identity, binary);
  };
  const readPair = async (
    file: ChangedFile,
  ): Promise<SecretSourcePair | undefined> => {
    const targetPath = normalizeRepositoryRelativePath(file.path);
    const rawBaseline = baselinePathFor(file, baselinePaths);
    const baselinePath =
      rawBaseline === undefined
        ? undefined
        : normalizeRepositoryRelativePath(rawBaseline);
    const reads = [
      baselinePath === undefined
        ? undefined
        : readSelected(
            context.baselineInspection.snapshotRoot,
            baselinePath,
            targetPath,
            baselineBinaryPaths.has(baselinePath),
          ),
      readSelected(
        context.targetInspection.snapshotRoot,
        targetPath,
        targetPath,
        targetBinaryPaths.has(targetPath),
      ),
    ] as const;
    const [baseline, target] = await Promise.all(reads).catch(
      async (error: unknown) => {
        // Keep the first read failure, but do not release the pair while its
        // other read is still active.
        await Promise.allSettled(reads);
        throw error;
      },
    );
    if (baseline === undefined && target === undefined) return undefined;
    return Object.freeze({
      ...(baseline === undefined ? {} : { baseline }),
      ...(target === undefined ? {} : { target }),
    });
  };
  for (
    let start = 0;
    start < changed.length;
    start += LIMITS.concurrency.sourcePairs
  ) {
    const settled = await Promise.allSettled(
      changed
        .slice(start, start + LIMITS.concurrency.sourcePairs)
        .map(readPair),
    );
    for (const result of settled) {
      if (result.status === "rejected") throw result.reason;
      if (result.value !== undefined) pairs.push(result.value);
    }
  }
  return Object.freeze(pairs);
}
