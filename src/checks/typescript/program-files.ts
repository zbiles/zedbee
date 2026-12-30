import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import { posix, resolve, relative } from "node:path";
import { equalMetadata, metadataFor } from "./snapshot-metadata.js";
import { LIMITS } from "../../shared/settings/limits.js";
import type { WorkspaceInspection } from "../../core/project/types.js";
import {
  capturedSourceRegistry,
  capturedSourceInput,
  capturedSourcePaths,
} from "../../core/project/source-capture.js";
import type { SnapshotRegistry } from "../../core/project/snapshot-registry.js";
import { IGNORED_DIRECTORY_NAMES } from "../../core/project/ignored-directories.js";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../../core/project/snapshot-root.js";
import { readContainedFile } from "../../core/project/read-contained-file.js";
import { joinSnapshotReaders } from "../../core/git/snapshot/work.js";
import { analysisStore } from "../../core/findings/analysis-reuse.js";
import type * as ts from "typescript";

const preparedInputs = Symbol("validated snapshot compiler inputs");
export const PROJECT_SOURCE = /\.(?:[cm]?[jt]sx?)$/iu;
const LOADABLE = /(?:\.(?:[cm]?[jt]sx?|json))$/iu;

export interface PreparedSnapshotProgramFiles {
  readonly canonicalRoot: string;
  readonly registry: SnapshotRegistry;
  readonly files: Map<string, string>;
  sources: Readonly<Record<string, string>>;
  readonly parsedConfigs: Map<string, Promise<ts.ParsedCommandLine>>;
  readonly extendedConfigs: Set<string>;
  readonly explicitProjects: Set<string>;
  readonly referencedConfigs: Set<string>;
  readonly validatedConfigs: Set<string>;
}

interface PendingSnapshotProgramFiles {
  readonly capture: SnapshotRegistry | undefined;
  readonly pending: Promise<PreparedSnapshotProgramFiles>;
}

interface CachedSnapshotProgramFiles {
  readonly prepared: PreparedSnapshotProgramFiles;
  readonly capture: SnapshotRegistry | undefined;
  readonly metadata: ReadonlyMap<string, string>;
}

export async function prepareSnapshotProgramFiles(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
): Promise<PreparedSnapshotProgramFiles> {
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  const store = analysisStore<
    CachedSnapshotProgramFiles | PendingSnapshotProgramFiles
  >(preparedInputs);
  const capture = capturedSourceRegistry(canonicalRoot, []);
  const key =
    workspace.canonicalRelativeRoot === undefined
      ? canonicalRoot
      : JSON.stringify([
          canonicalRoot,
          workspace.relativeRoot,
          workspace.canonicalRelativeRoot,
        ]);
  const cached = store?.get(key);
  if (cached !== undefined && cached.capture === capture) {
    if ("pending" in cached) return cached.pending;
    try {
      if (
        equalMetadata(
          cached.metadata,
          await metadataFor(cached.prepared.registry),
        )
      )
        return cached.prepared;
    } catch {
      // Reacquisition applies the normal containment/read error boundary.
    }
  }
  store?.delete(key);
  const acquisition = acquireSnapshotProgramFiles(
    canonicalRoot,
    store !== undefined,
    workspace,
  );
  const entry: PendingSnapshotProgramFiles = {
    capture,
    pending: acquisition.then(({ prepared }) => prepared),
  };
  // Install the promise before the first filesystem await finishes. Concurrent
  // workspaces share acquisition; a rejected or closed owner retains nothing.
  store?.set(key, entry, 512);
  try {
    const { prepared, metadata, bytes } = await acquisition;
    if (store?.get(key) === entry) {
      store.delete(key);
      if (metadata !== undefined)
        store.set(key, { prepared, capture, metadata }, bytes);
    }
    return prepared;
  } catch (error) {
    // The returned pending promise is observed by concurrent callers only.
    await entry.pending.catch(() => undefined);
    if (store?.get(key) === entry) store.delete(key);
    throw error;
  }
}

async function readLoadableFiles(
  registry: SnapshotRegistry,
  canonicalRoot: string,
): Promise<Map<string, string>> {
  const entries = registry.entries().filter((entry) => {
    if (entry.targetKind !== "file" || !LOADABLE.test(entry.repositoryPath))
      return false;
    const captured = capturedSourceInput(canonicalRoot, entry.repositoryPath);
    return captured === undefined || captured.text !== undefined;
  });
  const files = new Map<string, string>();
  for (
    let start = 0;
    start < entries.length;
    start += LIMITS.concurrency.fileReads
  ) {
    const batch = await joinSnapshotReaders(
      entries
        .slice(start, start + LIMITS.concurrency.fileReads)
        .map(
          async (entry) =>
            [
              entry.absolutePath,
              await readContainedFile(registry, entry.repositoryPath),
            ] as const,
        ),
    );
    for (const [path, text] of batch) files.set(path, text);
  }
  return files;
}

function overlayCapturedSources(
  files: Map<string, string>,
  canonicalRoot: string,
): void {
  for (const path of capturedSourcePaths(canonicalRoot)) {
    if (
      !PROJECT_SOURCE.test(path) ||
      path
        .split("/")
        .some((part) =>
          (IGNORED_DIRECTORY_NAMES as readonly string[]).includes(part),
        )
    )
      continue;
    const captured = capturedSourceInput(canonicalRoot, path)!;
    const absolutePath = resolve(canonicalRoot, path);
    if (captured.text === undefined) files.delete(absolutePath);
    else files.set(absolutePath, captured.text);
  }
}

async function addWorkspaceAliasFiles(
  files: Map<string, string>,
  registry: SnapshotRegistry,
  canonicalRoot: string,
  workspace: WorkspaceInspection,
): Promise<void> {
  if (workspace.canonicalRelativeRoot === undefined) return;
  const prefix =
    workspace.canonicalRelativeRoot === "."
      ? ""
      : `${workspace.canonicalRelativeRoot}/`;
  for (const entry of registry.entries()) {
    if (
      entry.targetKind !== "file" ||
      !LOADABLE.test(entry.repositoryPath) ||
      !entry.repositoryPath.startsWith(prefix)
    )
      continue;
    const alias = posix.join(
      workspace.relativeRoot,
      entry.repositoryPath.slice(prefix.length),
    );
    const absolute = resolve(canonicalRoot, alias);
    const captured = capturedSourceInput(canonicalRoot, alias);
    if (captured !== undefined) {
      if (captured.text !== undefined) files.set(absolute, captured.text);
      continue;
    }
    if (registry.resolve(alias)?.canonicalPath !== entry.canonicalPath)
      continue;
    files.set(absolute, await readContainedFile(registry, alias));
  }
}

function sourceRecord(
  files: ReadonlyMap<string, string>,
  canonicalRoot: string,
): Readonly<Record<string, string>> {
  const sources: Record<string, string> = {};
  for (const [absolute, source] of files) {
    const path = normalizeRepositoryPath(relative(canonicalRoot, absolute));
    if (path !== ".." && !path.startsWith("../")) sources[path] = source;
  }
  return Object.freeze(sources);
}

async function acquireSnapshotProgramFiles(
  canonicalRoot: string,
  reusable: boolean,
  workspace: WorkspaceInspection,
): Promise<{
  readonly prepared: PreparedSnapshotProgramFiles;
  readonly metadata: ReadonlyMap<string, string> | undefined;
  readonly bytes: number;
}> {
  const registry = await captureSnapshotRegistry(canonicalRoot);
  const before = reusable ? await metadataFor(registry) : undefined;
  const files = await readLoadableFiles(registry, canonicalRoot);
  // Keep the complete live inventory for unselected/config inputs. Selected
  // source files remain part of their explicit view even if removed on disk.
  overlayCapturedSources(files, canonicalRoot);
  // The registry indexes physical paths without traversing directory links.
  // A declared linked workspace's compiler sees the same contained files under
  // its lexical config directory; do not implicitly expose unrelated aliases.
  await addWorkspaceAliasFiles(files, registry, canonicalRoot, workspace);
  const prepared = {
    canonicalRoot,
    registry,
    files,
    sources: sourceRecord(files, canonicalRoot),
    parsedConfigs: new Map<string, Promise<ts.ParsedCommandLine>>(),
    extendedConfigs: new Set<string>(),
    explicitProjects: new Set<string>(),
    referencedConfigs: new Set<string>(),
    validatedConfigs: new Set<string>(),
  };
  const metadata =
    before !== undefined && equalMetadata(before, await metadataFor(registry))
      ? before
      : undefined;
  const bytes =
    [...files].reduce(
      (total, [path, text]) => total + path.length * 2 + text.length * 4 + 512,
      0,
    ) +
    (before?.size ?? 0) * 1024;
  return { prepared, metadata, bytes };
}
