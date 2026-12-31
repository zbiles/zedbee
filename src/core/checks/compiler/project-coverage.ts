import { assertRequiredInstallation } from "./required-installation.js";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { SnapshotSide } from "../../configuration/file-policy.js";
import type { WorkspaceInspection } from "../../project/types.js";
import type { CheckRunContext } from "../contract/adapter.js";
import type { AnalyzerOperation } from "../../findings/analyzer-diagnostic.js";
import {
  configurationIncompleteError,
  loadSnapshotProjectSet,
  type SnapshotProjectSet,
} from "./projects.js";

export interface SnapshotProjectCoverage {
  load(
    workspace: WorkspaceInspection,
    side: SnapshotSide,
  ): Promise<SnapshotProjectSet>;
  required(
    uncovered: readonly string[],
    workspace: WorkspaceInspection,
    side: SnapshotSide,
  ): Promise<readonly string[]>;
}

/** Keep project-wide diagnostics without making existing coverage debt mandatory.
 * Both sides share their loaded projects so detecting a lost include does not
 * build the baseline twice.
 */
export function createSnapshotProjectCoverage(
  context: CheckRunContext,
  checkId: "lint" | "types",
  dependencies?: CapturedDependencies,
  operation: AnalyzerOperation = "collect",
): SnapshotProjectCoverage {
  const projects = new Map<string, Promise<SnapshotProjectSet>>();
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, status }) =>
      status === "deleted" ? [] : [path],
    ),
  );
  const load: SnapshotProjectCoverage["load"] = (workspace, side) => {
    const key = `${side}:${workspace.relativeRoot}`;
    let pending = projects.get(key);
    if (pending === undefined) {
      pending = loadSnapshotProjectSet({
        snapshotRoot:
          side === "baseline"
            ? context.snapshots.baselineDir
            : context.snapshots.targetDir,
        repositoryRoot: context.repositoryRoot,
        workspace,
        dependencies,
        reusePurpose: checkId,
      })
        .then(async (project) => {
          if (dependencies !== undefined)
            await assertRequiredInstallation({
              programs: project.programs,
              repositoryRoot: context.repositoryRoot,
              inspection:
                side === "baseline"
                  ? context.baselineInspection
                  : context.targetInspection,
              workspace,
              dependencies,
              side,
              diagnosticMessages: context.config.reporting.messages,
            });
          return project;
        })
        .catch((error: unknown) => {
          throw (
            configurationIncompleteError(error, checkId, side, operation) ??
            error
          );
        });
      projects.set(key, pending);
    }
    return pending;
  };
  return {
    load,
    async required(uncovered, workspace, side) {
      context.signal.throwIfAborted();
      // The last commit cannot be corrected. A gap that still exists is
      // reported for the staged side, where it can be.
      if (side === "baseline") return [];
      const directlyRequired = (path: string) =>
        changed.has(path) ||
        context.policyForFile(checkId, path, side).when === "always";
      if (uncovered.every(directlyRequired)) return uncovered;
      const baselineWorkspace = context.baselineInspection.workspaces.find(
        ({ relativeRoot }) => relativeRoot === workspace.relativeRoot,
      );
      // A newly discovered project has no existing coverage debt to inherit.
      if (baselineWorkspace === undefined) return uncovered;
      const baseline = await load(baselineWorkspace, "baseline");
      context.signal.throwIfAborted();
      return uncovered.filter(
        (path) => directlyRequired(path) || baseline.covered.has(path),
      );
    },
  };
}
