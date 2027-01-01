import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { ContainedFileSizeError } from "../../../core/files/open-contained-file.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { InvalidUtf8Error } from "../../../shared/utf8.js";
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

function invalidEncoding(path: string): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "PYTHON_SOURCE_INVALID_UTF8",
    message: "A selected Python file is not valid UTF-8.",
    path,
    remediation:
      "Save the file as UTF-8 or exclude it from the Python checks, then scan again.",
  });
}

async function readSource(
  { registry, side }: { registry: SnapshotRegistry; side: SnapshotSide },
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
      // Unreadable characters in old code become placeholders, so a commit that
      // converts a file to UTF-8 can still be compared with it.
      requireValidUtf8: side === "target",
    });
  } catch (error) {
    if (error instanceof ContainedFileSizeError) throw sourceTooLarge(path);
    if (error instanceof InvalidUtf8Error) throw invalidEncoding(path);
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
    const text = await readSource({ registry, side }, path, bytes);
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
