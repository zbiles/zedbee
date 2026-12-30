import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContainedPath } from "../../shared/repository-path.js";
import {
  ImportSourceCapture,
  type ImportCaptureProvenance,
} from "./project-import-capture.js";
import { ImportDependencyCapture } from "./project-import-dependencies.js";
import { mirrorSnapshot } from "./snapshot-mirror.js";
import {
  attachDependencyLink,
  planDependencyLinks,
} from "./workspace-dependency-links.js";

export interface ProjectWorkspaceInput {
  /** Canonical live checkout root; used only to locate installed dependency roots. */
  readonly repositoryRoot: string;
  readonly snapshotRoot: string;
  readonly projectRoot: string;
  /** One-time setup import: freeze dependency bytes rather than link live packages. */
  readonly captureImportSources?: boolean;
  readonly importConfigPaths?: readonly string[];
}

export interface ProjectWorkspace {
  /** Owned temporary directory. */
  readonly root: string;
  /** Mirrored snapshot tree. */
  readonly treeRoot: string;
  /** Working directory for the formatter worker. */
  readonly workerCwd: string;
  acquireUse(): () => void;
  readonly importProvenance?: ImportCaptureProvenance;
  verifyImportSources?(): Promise<void>;
  dispose(): Promise<void>;
}

/** Freezes the bytes an import can read, dependencies included. */
async function captureSources(
  input: ProjectWorkspaceInput,
  treeRoot: string,
  capture: ImportSourceCapture,
  signal: AbortSignal,
): Promise<void> {
  await capture.copy(input.snapshotRoot, treeRoot, "repository");
  const links = await planDependencyLinks(input, treeRoot);
  const dependencies = new ImportDependencyCapture(capture, signal);
  for (const link of links) {
    signal.throwIfAborted();
    const { linkPath, target } = link;
    if (isContainedPath(treeRoot, target)) {
      await attachDependencyLink(treeRoot, link);
      continue;
    }
    const key = `dependency:${linkPath}`;
    const source = join(input.repositoryRoot, linkPath);
    await capture.recordLink(key, source, await realpath(source));
    await dependencies.copy(target, join(treeRoot, linkPath), key);
  }
  await capture.verify();
}

async function linkSources(
  input: ProjectWorkspaceInput,
  treeRoot: string,
  signal: AbortSignal,
): Promise<void> {
  await mirrorSnapshot(input.snapshotRoot, treeRoot, signal);
  for (const link of await planDependencyLinks(input, treeRoot))
    await attachDependencyLink(treeRoot, link);
}

async function writeBoundaryConfigs(root: string): Promise<void> {
  // Bound EditorConfig lookup above the mirror without touching the repository.
  await writeFile(join(root, ".editorconfig"), "root = true\n", {
    mode: 0o600,
  });
  // An explicit empty config lets native Prettier read only EditorConfig
  // when the snapshot has no Prettier config, without inventing provenance.
  await writeFile(join(root, "empty-prettier-config.json"), "{}\n", {
    mode: 0o600,
  });
}

/** Deletes a workspace once, and never while a session still uses it. */
class WorkspaceLifetime {
  private disposed = false;
  private activeUses = 0;

  constructor(private readonly root: string) {}

  acquireUse(): () => void {
    if (this.disposed)
      throw new Error("The formatting workspace has already been disposed.");
    this.activeUses++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeUses--;
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    if (this.activeUses > 0)
      throw new Error(
        "Project formatter cleanup could not be verified; its workspace was retained.",
      );
    this.disposed = true;
    await rm(this.root, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function createProjectWorkspace(
  input: ProjectWorkspaceInput,
  signal: AbortSignal = new AbortController().signal,
): Promise<ProjectWorkspace> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "zedbee-project-workspace-")),
  );
  const treeRoot = join(root, "tree");
  const capture = input.captureImportSources
    ? new ImportSourceCapture(signal, input.importConfigPaths)
    : undefined;
  try {
    await mkdir(treeRoot, { recursive: true });
    await writeBoundaryConfigs(root);
    if (capture === undefined) await linkSources(input, treeRoot, signal);
    else await captureSources(input, treeRoot, capture, signal);
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const workerCwd = join(treeRoot, ...input.projectRoot.split("/"));
  await mkdir(workerCwd, { recursive: true });
  const lifetime = new WorkspaceLifetime(root);
  return Object.freeze({
    root,
    treeRoot,
    workerCwd,
    acquireUse: () => lifetime.acquireUse(),
    ...(capture === undefined
      ? {}
      : {
          importProvenance: capture.provenance(),
          verifyImportSources: () => capture.verify(),
        }),
    dispose: () => lifetime.dispose(),
  });
}
