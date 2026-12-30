import { isUtf8 } from "node:buffer";
import { resolve } from "node:path";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { sha256Hex } from "../../../../shared/sha256.js";
import { captureSnapshotRegistry } from "../../../../core/project/capture-snapshot-registry.js";
import { ContainedFileSizeError } from "../../../../core/project/open-contained-file.js";
import { readContainedBytes } from "../../../../core/project/read-contained-bytes.js";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../../../../core/project/snapshot-root.js";
import {
  type AnalysisSourceCapture,
  Capture,
  type CapturedSourceInput,
  type RootInput,
} from "../../../../core/project/source-capture.js";

export interface AnalysisSourceSelection {
  readonly snapshotRoot: string;
  readonly paths: readonly string[];
}

function assertSelections(
  selections: readonly AnalysisSourceSelection[],
): void {
  if (
    !Array.isArray(selections) ||
    selections.some(
      (selection) =>
        !selection ||
        typeof selection.snapshotRoot !== "string" ||
        !Array.isArray(selection.paths) ||
        selection.paths.some((path: unknown) => typeof path !== "string") ||
        Object.keys(selection).some(
          (key) => !["snapshotRoot", "paths"].includes(key),
        ),
    )
  )
    throw new TypeError("Invalid source selections.");
}

function withinSelectionCapacity(
  selections: readonly AnalysisSourceSelection[],
): boolean {
  if (selections.length > LIMITS.sourceCapture.files) return false;
  let paths = 0;
  let pathUnits = 0;
  for (const selection of selections) {
    paths += selection.paths.length;
    if (paths > LIMITS.sourceCapture.files) return false;
    pathUnits += selection.snapshotRoot.length;
    for (const path of selection.paths) pathUnits += path.length;
  }
  return pathUnits <= LIMITS.sourceCapture.pathBytes;
}

interface SelectionGroup {
  readonly paths: Set<string>;
  readonly aliases: Set<string>;
}

/** One group per physical root, however many spellings selected it. */
async function groupByCanonicalRoot(
  selections: readonly AnalysisSourceSelection[],
): Promise<ReadonlyMap<string, SelectionGroup>> {
  const grouped = new Map<string, SelectionGroup>();
  for (const selection of selections) {
    const root = await canonicalizeSnapshotRoot(selection.snapshotRoot);
    let group = grouped.get(root);
    if (group === undefined) {
      group = { paths: new Set(), aliases: new Set([root]) };
      grouped.set(root, group);
    }
    group.aliases.add(resolve(selection.snapshotRoot));
    for (const path of selection.paths) group.paths.add(path);
  }
  return grouped;
}

async function captureInput(
  registry: SnapshotRegistry,
  path: string,
  remainingBytes: number,
): Promise<CapturedSourceInput> {
  const entry = registry.resolve(path);
  if (entry?.targetKind !== "file")
    return Object.freeze({
      entry,
      text: undefined,
      byteLength: 0,
      digest: undefined,
      validUtf8: undefined,
    });
  // This raw checked read deliberately does not consult the active view.
  const bytes = await readContainedBytes(registry, path, {
    maxBytes: Math.min(LIMITS.sourceCapture.fileBytes, remainingBytes),
  });
  return Object.freeze({
    entry,
    text: bytes.toString("utf8"),
    byteLength: bytes.length,
    digest: sha256Hex(bytes),
    validUtf8: isUtf8(bytes),
  });
}

/** Acquire a new immutable view, even when called inside an older view.
 * A capacity bypass returns no partial owner. Ordinary trust/read errors reject.
 */
export async function captureAnalysisSources(
  selections: readonly AnalysisSourceSelection[],
): Promise<AnalysisSourceCapture | undefined> {
  assertSelections(selections);
  if (!withinSelectionCapacity(selections)) return undefined;
  // Copied before the first await, so later caller edits cannot change the view.
  const grouped = await groupByCanonicalRoot(
    selections.map((selection) => ({
      snapshotRoot: selection.snapshotRoot,
      paths: [...selection.paths],
    })),
  );
  const owner = new Capture();
  let acquired = false;
  let remainingBytes = LIMITS.sourceCapture.totalBytes;
  try {
    for (const [root, group] of grouped) {
      const registry = await captureSnapshotRegistry(root, [...group.paths]);
      const input: RootInput = { registry, files: new Map() };
      for (const alias of group.aliases) owner.roots.set(alias, input);
      for (const path of group.paths) {
        const captured = await captureInput(registry, path, remainingBytes);
        remainingBytes -= captured.byteLength;
        input.files.set(path, captured);
      }
    }
    acquired = true;
    return owner;
  } catch (error) {
    if (error instanceof ContainedFileSizeError) return undefined;
    throw error;
  } finally {
    if (!acquired) await owner.close();
  }
}
