import {
  leavesFolder,
  normalizeRepositoryPath,
} from "#src/shared/repository-path.js";
import { posix, resolve, relative } from "node:path";
import { addNextEnvironments } from "./next-environment.js";
import { findLinkedFolders, type LinkedFolders } from "./linked-folders.js";
import { equalMetadata, metadataFor } from "./snapshot-metadata.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import {
  capturedSourceRegistry,
  capturedSourceInput,
  capturedSourcePaths,
} from "#src/core/files/source-capture.js";
import type {
  SnapshotRegistry,
  SnapshotRegistryEntry,
} from "#src/core/files/snapshot-registry.js";
import {
  hasIgnoredDirectorySegment,
  TOOL_DIRECTORY_SET,
} from "#src/core/files/ignored-directories.js";
import { captureImportableRegistry } from "#src/core/files/capture-snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "#src/core/files/snapshot-root.js";
import { readContainedFile } from "#src/core/files/read-contained-file.js";
import { joinSnapshotReaders } from "#src/core/git/snapshot/work.js";
import { analysisStore } from "#src/core/findings/analysis-reuse.js";
import type * as ts from "typescript";

const preparedInputs = Symbol("validated snapshot compiler inputs");
export const PROJECT_SOURCE = /\.(?:[cm]?[jt]sx?)$/iu;
const JAVASCRIPT = /\.[cm]?jsx?$/iu;
const CHECKS_SCRIPTS = /"(?:allow|check)Js"/u;
const LOADABLE = /(?:\.(?:[cm]?[jt]sx?|json))$/iu;

export interface PreparedSnapshotProgramFiles {
  readonly canonicalRoot: string;
  readonly registry: SnapshotRegistry;
  readonly files: Map<string, string>;
  readonly linkedFolders: LinkedFolders;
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
  const isBuiltScript = ({ repositoryPath }: SnapshotRegistryEntry) =>
    JAVASCRIPT.test(repositoryPath) &&
    hasIgnoredDirectorySegment(repositoryPath);
  await readEntries(
    files,
    registry,
    entries.filter((entry) => !isBuiltScript(entry)),
  );
  const scripts = entries.filter(isBuiltScript);
  // Without these options TypeScript only asks whether a script exists, and
  // committed build output can be very large.
  if (
    [...files].some(
      ([path, text]) => path.endsWith(".json") && CHECKS_SCRIPTS.test(text),
    )
  )
    await readEntries(files, registry, scripts);
  else for (const { absolutePath } of scripts) files.set(absolutePath, "");
  return files;
}

async function readEntries(
  files: Map<string, string>,
  registry: SnapshotRegistry,
  entries: readonly SnapshotRegistryEntry[],
): Promise<void> {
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
}

function overlayCapturedSources(
  files: Map<string, string>,
  canonicalRoot: string,
): void {
  for (const path of capturedSourcePaths(canonicalRoot)) {
    if (
      !PROJECT_SOURCE.test(path) ||
      path.split("/").some((part) => TOOL_DIRECTORY_SET.has(part))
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
    if (!leavesFolder(path)) sources[path] = source;
  }
  return Object.freeze(sources);
}

/** The same files, with every config that `configured` has loaded. */
export function replaceConfigs(
  prepared: PreparedSnapshotProgramFiles,
  configured: PreparedSnapshotProgramFiles,
): PreparedSnapshotProgramFiles {
  const { canonicalRoot, registry } = prepared;
  const configs = configured.validatedConfigs;
  const files = new Map(prepared.files);
  for (const path of configs)
    files.set(
      resolve(canonicalRoot, path),
      configured.files.get(resolve(configured.canonicalRoot, path))!,
    );
  return {
    ...newProgramFiles(canonicalRoot, files),
    linkedFolders: prepared.linkedFolders,
    registry: {
      ...registry,
      resolve: (path) =>
        (configs.has(path) ? configured.registry : registry).resolve(path),
    },
  };
}

function newProgramFiles(
  canonicalRoot: string,
  files: Map<string, string>,
): Omit<PreparedSnapshotProgramFiles, "registry" | "linkedFolders"> {
  return {
    canonicalRoot,
    files,
    sources: sourceRecord(files, canonicalRoot),
    parsedConfigs: new Map(),
    extendedConfigs: new Set(),
    explicitProjects: new Set(),
    referencedConfigs: new Set(),
    validatedConfigs: new Set(),
  };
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
  const registry = await captureImportableRegistry(canonicalRoot);
  const before = reusable ? await metadataFor(registry) : undefined;
  const files = await readLoadableFiles(registry, canonicalRoot);
  // Keep the complete live inventory for unselected/config inputs. Selected
  // source files remain part of their explicit view even if removed on disk.
  overlayCapturedSources(files, canonicalRoot);
  // The registry indexes physical paths without traversing directory links.
  // A declared linked workspace's compiler sees the same contained files under
  // its lexical config directory; do not implicitly expose unrelated aliases.
  await addWorkspaceAliasFiles(files, registry, canonicalRoot, workspace);
  addNextEnvironments(files);
  const prepared = {
    ...newProgramFiles(canonicalRoot, files),
    registry,
    linkedFolders: findLinkedFolders(
      registry,
      workspace.canonicalRelativeRoot === undefined
        ? undefined
        : resolve(canonicalRoot, workspace.relativeRoot),
    ),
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
