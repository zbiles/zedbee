import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import { ContainedFileSizeError } from "../../../core/project/open-contained-file.js";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { PythonCheckId } from "./adapters.js";
import { engineCheck } from "./analysis-side.js";
import {
  pythonChangedPaths,
  comparesBaseline,
  pythonAnalyzes,
} from "./selection.js";
import type { PythonCheck, PythonSnapshotFile } from "./snapshot-contract.js";

interface SelectedFile {
  readonly path: string;
  readonly checks: readonly PythonCheck[];
}

function analyzes(
  context: CheckRunContext,
  id: PythonCheckId,
  path: string,
  side: SnapshotSide,
): boolean {
  if (side === "baseline" && !comparesBaseline(id)) return false;
  return pythonAnalyzes(id, path, context.policyForFile, side);
}

function selectFiles(
  context: CheckRunContext,
  side: SnapshotSide,
): SelectedFile[] {
  const selected = pythonChangedPaths(context.changeSet, side)
    .map((path) => ({
      path,
      checks: (Object.keys(engineCheck) as PythonCheckId[])
        .filter((id) => analyzes(context, id, path, side))
        .map((id) => engineCheck[id]),
    }))
    .filter((file) => file.checks.length > 0);
  if (selected.length > 1000)
    throw new CheckIncompleteError({
      code: "PYTHON_SOURCE_LIMIT",
      message: "Python analysis selected more than 1000 files.",
      path: selected[1000]!.path,
      remediation:
        "Scan a smaller set of changed Python files or exclude files and retry.",
    });
  return selected;
}

function sourceTooLarge(path: string): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "PYTHON_SOURCE_LIMIT",
    message: "Selected Python source exceeds the analysis size limit.",
    path,
    remediation:
      "Scan a smaller set of changed Python files or exclude this file and retry.",
  });
}

async function readSource(
  registry: SnapshotRegistry,
  path: string,
  usedBytes: number,
): Promise<string> {
  const entry = registry.exact(path);
  if (!entry || entry.kind !== "file")
    throw new CheckIncompleteError({
      code: "PYTHON_SOURCE_UNAVAILABLE",
      message: "A selected Python file could not be safely read.",
      path,
      remediation: "Check the selected file and scan again.",
    });
  const remaining = LIMITS.python.sessionBytes - usedBytes;
  try {
    return await readContainedFile(registry, path, {
      maxBytes: Math.max(1, Math.min(LIMITS.python.sourceBytes, remaining)),
      requireValidUtf8: true,
    });
  } catch (error) {
    if (error instanceof ContainedFileSizeError) throw sourceTooLarge(path);
    throw error;
  }
}

/** Read the changed Python files of one snapshot, within the session budget. */
export async function capturePythonSources(
  context: CheckRunContext,
  side: SnapshotSide,
): Promise<PythonSnapshotFile[]> {
  const root =
    side === "baseline"
      ? context.snapshots.baselineDir
      : context.snapshots.targetDir;
  const selected = selectFiles(context, side);
  if (!selected.length) return [];
  const registry = await captureSnapshotRegistry(
    await canonicalizeSnapshotRoot(root),
    selected.map((file) => file.path),
  );
  const sources: PythonSnapshotFile[] = [];
  let bytes = 0;
  for (const { path, checks } of selected) {
    const text = await readSource(registry, path, bytes);
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes > LIMITS.python.sessionBytes) throw sourceTooLarge(path);
    sources.push({
      path,
      text,
      policy: { checks, complexityThreshold: 0, readabilityThreshold: 0 },
    });
  }
  return sources;
}
