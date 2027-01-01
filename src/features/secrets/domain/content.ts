import { defined } from "../../../shared/defined.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { ChangedFile } from "../../../core/git/change-set.js";
import type { UnsupportedIndexEntry } from "../../../core/git/snapshot/pair.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { capturedSourceRegistry } from "../../../core/files/source-capture.js";
import { RepositoryInspectionError } from "../../../core/files/inspection-error.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { hasUnsupportedName } from "../../../core/project/source-paths.js";
import { selectedChangedPaths } from "../../../core/checks/project/changed-file-paths.js";
import { unsafeSecretFile } from "./content-error.js";
import { readTextSource, type SecretTextSource } from "./read-text-source.js";

interface SecretSourcePair {
  readonly baseline?: SecretTextSource;
  readonly target?: SecretTextSource;
}

function binaryPaths(
  entries: readonly UnsupportedIndexEntry[] = [],
): ReadonlySet<string> {
  return new Set(
    entries.filter((entry) => entry.kind === "binary").map(({ path }) => path),
  );
}

/** Reads one side's selected files, inventorying the live snapshot only once. */
class SideReader {
  readonly #root: string;
  readonly #binary: ReadonlySet<string>;
  /** Shared so equal snapshot roots reuse one inventory of both sides' paths. */
  readonly #inventories: LiveInventories;

  constructor(
    root: string,
    binary: ReadonlySet<string>,
    inventories: LiveInventories,
  ) {
    this.#root = root;
    this.#binary = binary;
    this.#inventories = inventories;
  }

  async read(
    path: string,
    identityPath: string,
  ): Promise<SecretTextSource | undefined> {
    const registry =
      capturedSourceRegistry(this.#root, [path]) ??
      (await this.#inventories.get(this.#root, path));
    return readTextSource(registry, path, identityPath, this.#binary.has(path));
  }
}

/** Snapshot registries by root, each captured on first use. */
class LiveInventories {
  readonly #required = new Map<string, Set<string>>();
  readonly #registries = new Map<string, Promise<SnapshotRegistry>>();

  require(root: string, path: string): void {
    let paths = this.#required.get(root);
    if (paths === undefined) {
      paths = new Set();
      this.#required.set(root, paths);
    }
    paths.add(path);
  }

  get(root: string, requestedPath: string): Promise<SnapshotRegistry> {
    let pending = this.#registries.get(root);
    if (pending === undefined) {
      const paths = [...(this.#required.get(root) ?? [])];
      pending = captureSnapshotRegistry(root, paths).catch((error: unknown) => {
        const failed =
          error instanceof RepositoryInspectionError &&
          error.path !== undefined &&
          paths.includes(error.path)
            ? error.path
            : requestedPath;
        throw unsafeSecretFile(failed);
      });
      this.#registries.set(root, pending);
    }
    return pending;
  }
}

interface ChangedPair {
  readonly targetPath: string;
  readonly baselinePath: string | undefined;
}

function changedPairs(context: CheckRunContext): readonly ChangedPair[] {
  const targetPaths = selectedChangedPaths(context, "secrets", "target");
  const baselinePaths = selectedChangedPaths(context, "secrets", "baseline");
  // A link's old text is a path, so the file that replaces it is all new.
  const baselineLinks = new Set(context.snapshots?.baselineSymlinkPaths);
  // A link holds only a path. The file it names is scanned when it changes.
  const targetLinks = new Set(context.snapshots?.symlinkPaths);
  const baselinePathFor = (file: ChangedFile): string | undefined => {
    const path = file.previousPath ?? file.path;
    return file.status === "added" ||
      hasUnsupportedName(path) ||
      baselineLinks.has(path) ||
      !baselinePaths.has(path)
      ? undefined
      : path;
  };
  return [...context.changeSet.files.values()]
    .filter(
      ({ path, status }) =>
        status !== "deleted" && targetPaths.has(path) && !targetLinks.has(path),
    )
    .sort((left, right) => compareCodeUnits(left.path, right.path))
    .map((file) => ({
      targetPath: file.path,
      baselinePath: baselinePathFor(file),
    }));
}

function createSideReaders(
  context: CheckRunContext,
  changed: readonly ChangedPair[],
): Readonly<Record<SnapshotSide, SideReader>> {
  const baselineRoot = context.baselineInspection.snapshotRoot;
  const targetRoot = context.targetInspection.snapshotRoot;
  const inventories = new LiveInventories();
  for (const { targetPath, baselinePath } of changed) {
    inventories.require(targetRoot, targetPath);
    if (baselinePath !== undefined)
      inventories.require(baselineRoot, baselinePath);
  }
  return {
    baseline: new SideReader(
      baselineRoot,
      binaryPaths(context.snapshots?.baselineUnsupportedEntries),
      inventories,
    ),
    target: new SideReader(
      targetRoot,
      binaryPaths(context.snapshots?.unsupportedEntries),
      inventories,
    ),
  };
}

async function readPair(
  readers: Readonly<Record<SnapshotSide, SideReader>>,
  changed: ChangedPair,
): Promise<SecretSourcePair | undefined> {
  const targetPath = normalizeRepositoryRelativePath(changed.targetPath);
  const baselinePath =
    changed.baselinePath === undefined
      ? undefined
      : normalizeRepositoryRelativePath(changed.baselinePath);
  const reads = [
    baselinePath === undefined
      ? undefined
      : readers.baseline.read(baselinePath, targetPath),
    readers.target.read(targetPath, targetPath),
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
    ...defined({ baseline, target }),
  });
}

export async function collectSecretSourcePairs(
  context: CheckRunContext,
): Promise<readonly SecretSourcePair[]> {
  const changed = changedPairs(context);
  const readers = createSideReaders(context, changed);
  const pairs: SecretSourcePair[] = [];
  for (
    let start = 0;
    start < changed.length;
    start += LIMITS.concurrency.sourcePairs
  ) {
    const settled = await Promise.allSettled(
      changed
        .slice(start, start + LIMITS.concurrency.sourcePairs)
        .map((pair) => readPair(readers, pair)),
    );
    for (const result of settled) {
      if (result.status === "rejected") throw result.reason;
      if (result.value !== undefined) pairs.push(result.value);
    }
  }
  return Object.freeze(pairs);
}
