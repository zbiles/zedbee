import type { ChangeSet } from "../../../core/git/change-set.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../../core/configuration/file-policy.js";
import { usesProjectEngine } from "../../../core/configuration/project-engine.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";

const PYTHON_SOURCE = /\.pyi?$/u;

/** Formatting reads the earlier version itself, only when it finds a problem. */
export function comparesBaseline(checkId: CheckId): boolean {
  return checkId !== "formatting";
}

/**
 * Whether managed Python tools cover this file. A project's own Prettier
 * formats every file it selects, so Ruff must not format them as well.
 */
export function pythonAnalyzes(
  checkId: CheckId,
  path: string,
  policyForFile: FilePolicyResolver,
  side: SnapshotSide = "target",
): boolean {
  const policy = policyForFile(checkId, path, side);
  return (
    policy.severity !== "off" &&
    !(checkId === "formatting" && usesProjectEngine(policy))
  );
}

/** Whether the change adds or edits Python that this check covers. */
export function hasPythonChange(
  changes: ChangeSet,
  checkId: CheckId,
  policyForFile: FilePolicyResolver,
): boolean {
  return pythonChangedPaths(changes, "target").some((path) =>
    pythonAnalyzes(checkId, path, policyForFile),
  );
}

/** Only explicit changed endpoints can reach the Python analyzer. */
export function pythonChangedPaths(
  changes: ChangeSet,
  side: SnapshotSide,
): string[] {
  const paths: string[] = [];
  for (const file of changes.files.values()) {
    if (
      side === "baseline" &&
      (file.status === "added" ||
        file.status === "deleted" ||
        !PYTHON_SOURCE.test(file.path))
    )
      continue;
    if (side === "target" && file.status === "deleted") continue;
    const path =
      side === "baseline" ? (file.previousPath ?? file.path) : file.path;
    if (PYTHON_SOURCE.test(path)) paths.push(path);
  }
  return paths;
}
