import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { sha256Hex } from "../../shared/sha256.js";
import type {
  SnapshotRegistry,
  SnapshotRegistryEntry,
} from "./snapshot-registry.js";

export interface AnalysisSourceCapture {
  close(): Promise<void>;
}

export interface CapturedSourceInput {
  readonly entry: SnapshotRegistryEntry | undefined;
  readonly text: string | undefined;
  readonly byteLength: number;
  readonly validUtf8: boolean | undefined;
  readonly digest: string | undefined;
}

export interface RootInput {
  readonly registry: SnapshotRegistry;
  readonly files: Map<string, CapturedSourceInput>;
}

export class Capture implements AnalysisSourceCapture {
  closed = false;
  readonly roots = new Map<string, RootInput>();
  async close(): Promise<void> {
    this.closed = true;
    for (const root of this.roots.values()) root.files.clear();
    this.roots.clear();
  }
}

const current = new AsyncLocalStorage<Capture>();

export async function withAnalysisSourceCapture<T>(
  capture: AnalysisSourceCapture,
  run: () => Promise<T>,
): Promise<T> {
  if (!(capture instanceof Capture))
    throw new TypeError("Invalid source capture owner.");
  if (capture.closed) throw new Error("Source capture is closed.");
  return current.run(capture, async () => {
    const result = await run();
    if (capture.closed) throw new Error("Source capture is closed.");
    return result;
  });
}

function activeRoot(root: string): RootInput | undefined {
  const owner = current.getStore();
  if (owner?.closed) throw new Error("Source capture is closed.");
  return owner?.roots.get(resolve(root));
}

/** Undefined means unselected; a selected missing entry is a captured absence. */
export function capturedSourceInput(
  root: string,
  path: string,
): CapturedSourceInput | undefined {
  return activeRoot(root)?.files.get(path);
}

/** Never substitute a partial view for a whole-tree or unselected inventory. */
export function capturedSourceRegistry(
  root: string,
  paths: readonly string[],
): SnapshotRegistry | undefined {
  const input = activeRoot(root);
  return input !== undefined && paths.every((path) => input.files.has(path))
    ? input.registry
    : undefined;
}

/** Selected logical paths only, never a replacement for a complete inventory. */
export function capturedSourcePaths(root: string): readonly string[] {
  return Object.freeze([...(activeRoot(root)?.files.keys() ?? [])]);
}

/** The capture this async context runs inside, open or closed. */
export function currentSourceCapture(): Capture | undefined {
  return current.getStore();
}

export function hasAnalysisSourceCapture(): boolean {
  const owner = current.getStore();
  if (owner?.closed) throw new Error("Source capture is closed.");
  return owner !== undefined;
}

/** Runs an analysis as if these files of the snapshot had other contents. */
export async function withReplacedSources<T>(
  registry: SnapshotRegistry,
  sources: ReadonlyMap<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  const capture = new Capture();
  const files = new Map<string, CapturedSourceInput>();
  for (const [path, text] of sources)
    files.set(path, {
      entry: registry.resolve(path),
      text,
      byteLength: Buffer.byteLength(text),
      validUtf8: true,
      digest: sha256Hex(text),
    });
  capture.roots.set(resolve(registry.snapshotRoot), { registry, files });
  try {
    return await withAnalysisSourceCapture(capture, run);
  } finally {
    await capture.close();
  }
}
