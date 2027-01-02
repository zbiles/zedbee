import type { SourceMoveFile } from "#src/core/findings/attribution/move-entities.js";
import { analysisStore } from "#src/core/findings/analysis-reuse.js";
import { canonicalizeSnapshotRoot } from "#src/core/files/snapshot-root.js";
import { readContainedFile } from "#src/core/files/read-contained-file.js";
import type { SnapshotRegistry } from "#src/core/files/snapshot-registry.js";
import { captureSnapshotRegistry } from "#src/core/files/capture-snapshot-registry.js";
import { IGNORED_DIRECTORY_NAMES } from "#src/core/files/ignored-directories.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { CheckRunContext } from "../contract/adapter.js";

type Sources = Readonly<Record<string, Omit<SourceMoveFile, "policyIdentity">>>;

/** The changed source files of both snapshots, parsed for movable entities. */
export type MoveSources = Readonly<{ baseline: Sources; target: Sources }>;

type SelectedPaths = Readonly<{
  baseline: ReadonlySet<string>;
  target: ReadonlySet<string>;
}>;

const capturedMoves = Symbol("captured selected move sources v1");

const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set(
  IGNORED_DIRECTORY_NAMES,
);

export function isMovableSourcePath(path: string): boolean {
  return /\.(?:[cm]?[jt]sx?)$/iu.test(path);
}

/** Reads both sides one after the other, under one shared budget. */
class MoveSourceCapture {
  private bytes = 0;
  private entities = 0;
  private fileCount = 0;

  constructor(
    private readonly context: CheckRunContext,
    private readonly selected: SelectedPaths,
  ) {}

  async capture(): Promise<MoveSources> {
    return {
      baseline: await this.captureSide("baseline"),
      target: await this.captureSide("target"),
    };
  }

  private async captureSide(side: "baseline" | "target"): Promise<Sources> {
    const { baselineInspection, targetInspection, snapshots, signal } =
      this.context;
    const [inspection, directory] =
      side === "baseline"
        ? [baselineInspection, snapshots.baselineDir]
        : [targetInspection, snapshots.targetDir];
    const membership = new Set(
      inspection.workspaces.flatMap((workspace) => workspace.sourceFiles),
    );
    const paths = [...this.selected[side]].filter(
      (path) => membership.has(path) && isMovableSourcePath(path),
    );
    this.fileCount += paths.length;
    if (this.fileCount > LIMITS.sourceMoves.files)
      throw new RangeError("Move source budget");
    const root = await canonicalizeSnapshotRoot(directory);
    if (root !== inspection.snapshotRoot)
      throw new TypeError("Move capture inspection mismatch");
    const registry = await captureSnapshotRegistry(root, paths);
    const files: Record<string, Sources[string]> = {};
    for (const path of paths.sort()) {
      signal.throwIfAborted();
      if (isOrdinaryFile(registry, path))
        files[path] = await this.readFile(registry, path);
    }
    return files;
  }

  private async readFile(
    registry: SnapshotRegistry,
    path: string,
  ): Promise<Sources[string]> {
    const source = await readContainedFile(registry, path, {
      maxBytes: Math.min(
        LIMITS.sourceMoves.fileBytes,
        LIMITS.sourceMoves.totalBytes - this.bytes,
      ),
    });
    this.bytes += Buffer.byteLength(source);
    // Loads the TypeScript compiler, which most commands never need.
    const { collectMetricEntitySpans } =
      await import("#src/core/findings/attribution/entities.js");
    const entities = collectMetricEntitySpans(source, path);
    this.entities += entities.length;
    if (this.entities > LIMITS.sourceMoves.entities)
      throw new RangeError("Move entity budget");
    return { source, entities };
  }
}

/** Links and files under ignored folders never supply moved source. */
function isOrdinaryFile(registry: SnapshotRegistry, path: string): boolean {
  const entry = registry.resolve(path);
  if (entry === undefined)
    throw new TypeError("Move capture source unavailable");
  return (
    entry.kind === "file" &&
    entry.targetKind === "file" &&
    !path.split("/").some((part) => IGNORED_DIRECTORIES.has(part)) &&
    entry.canonicalPath === entry.absolutePath
  );
}

/** Shares one capture between the checks of a scan that select the same files. */
export function captureMoveSources(
  context: CheckRunContext,
  selected: SelectedPaths,
  key: string | undefined,
): Promise<MoveSources> {
  const store = analysisStore<Promise<MoveSources>>(capturedMoves);
  let captured = key === undefined ? undefined : store?.get(key);
  if (captured === undefined) {
    captured = new MoveSourceCapture(context, selected).capture();
    if (key !== undefined)
      store?.set(key, captured, LIMITS.sourceMoves.totalBytes * 6);
  }
  return captured;
}
