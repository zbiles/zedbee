import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import {
  unknown,
  type CompilerChangeInputs,
  type WorkspaceIndependenceProof,
  isPackageSpecifier,
} from "./compiler-scope-session.js";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import type { WorkspaceInspection } from "../../core/project/types.js";
import { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { InspectionContext } from "../contract/adapter.js";

/** An installed merge can reuse ordinary observation-cache results. Only pay
 * for the extra merge proof if independent inputs could avoid a missing install. */
function mayNeedInstallation(
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): boolean {
  const declarations = workspace.dependencyDeclarations;
  if (declarations.length === 0 || declarations.length > 128) return false;
  const dependencies = new CapturedDependencies({ repositoryRoot });
  return declarations.some(
    ({ name, section }) =>
      section !== "optionalDependencies" &&
      isPackageSpecifier(name) &&
      !dependencies.fileExists(
        resolve(
          repositoryRoot,
          workspace.relativeRoot,
          "node_modules",
          name,
          "package.json",
        ),
      ) &&
      !dependencies.fileExists(
        resolve(repositoryRoot, "node_modules", name, "package.json"),
      ) &&
      dependencies.failure() === undefined,
  );
}

/** Both sides hold the path as the same-mode regular file, never a link. */
async function sameRegularFileMode(
  context: InspectionContext,
  path: string,
): Promise<boolean> {
  const modes: number[] = [];
  for (const inspection of [
    context.baselineInspection,
    context.targetInspection,
  ]) {
    context.signal?.throwIfAborted();
    if (inspection.fileSymlinkTargets?.includes(path) !== false) return false;
    try {
      const registry = await captureSnapshotRegistry(inspection.snapshotRoot, [
        path,
      ]);
      if (
        registry.entries().some((entry) => entry.kind === "symlink") ||
        registry.exact(path)?.kind !== "file"
      )
        return false;
      const stat = await lstat(resolve(inspection.snapshotRoot, path));
      if (!stat.isFile()) return false;
      modes.push(stat.mode);
    } catch {
      context.signal?.throwIfAborted();
      return false;
    }
  }
  return modes[0] === modes[1];
}

async function ordinaryDataEdits(
  context: InspectionContext,
  paths: ReadonlySet<string>,
): Promise<boolean> {
  if (paths.size > 128) return false;
  const renamedFrom = new Set(
    [...context.changeSet.files.values()].map((change) => change.previousPath),
  );
  for (const path of paths) {
    if (
      context.changeSet.files.get(path)?.status !== "modified" ||
      renamedFrom.has(path)
    )
      return false;
    if (!(await sameRegularFileMode(context, path))) return false;
  }
  return true;
}

/** Changed paths that do not already settle the question by themselves. */
export interface ProofCandidate {
  readonly changes: CompilerChangeInputs;
  readonly separateInstall: boolean;
  readonly changedPaths: readonly string[];
}

/** Decides cheaply whether a closed graph could show independence at all. */
export async function independenceCandidate(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): Promise<ProofCandidate | WorkspaceIndependenceProof> {
  if (
    context.config.checks.lint.when === "always" ||
    context.config.checks.types.when === "always" ||
    context.config.checks.lint.engine === "project"
  )
    return unknown;
  const changes = await classifyCompilerChanges(context);
  const separateInstall = changes.separateNpmRoots.has(workspace.relativeRoot);
  const changedPaths = [...changes.sourcePaths, ...changes.localNpmInputs];
  // On each merge parent, only separately locked installations can omit
  // unchanged siblings. Unclassified paths still require a closed resolution
  // graph. A probe into a changed asset or its metadata leaves the check active.
  if (
    !changes.complete ||
    changes.requiresBroadComparison ||
    (context.mergeComparison && !separateInstall) ||
    (changes.unclassifiedPaths.size > 0 &&
      !context.mergeComparison &&
      (!separateInstall ||
        !(await ordinaryDataEdits(context, changes.unclassifiedPaths)))) ||
    changedPaths.length + changes.unclassifiedPaths.size === 0 ||
    (changes.localNpmInputs.size !== 0 && !separateInstall)
  )
    return unknown;
  const prefix =
    workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;
  if (
    [...changedPaths, ...changes.unclassifiedPaths].some((path) =>
      path.startsWith(prefix),
    )
  )
    return { independent: false, reason: "changed-input" };
  if (
    context.mergeComparison &&
    !mayNeedInstallation(context.repositoryRoot, workspace)
  )
    return unknown;
  return { changes, separateInstall, changedPaths };
}
