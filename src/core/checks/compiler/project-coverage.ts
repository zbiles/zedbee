import type * as ts from "typescript";
import { defined } from "../../../shared/defined.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { contextSnapshot } from "../project/snapshot-side.js";
import type { WorkspaceSnapshot } from "./config/config.js";
import { SnapshotConfigurationError } from "./config/config-validation.js";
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

interface ProjectLoading {
  readonly dependencies?: CapturedDependencies | undefined;
  readonly operation?: AnalyzerOperation;
  /** Which documentation comments to parse; all of them by default. */
  readonly jsDocParsingMode?: ts.JSDocParsingMode;
}

/** Loads each side's projects once, however many callers ask for them. */
function createProjectLoader(
  context: CheckRunContext,
  checkId: "lint" | "types",
  { dependencies, operation = "collect", jsDocParsingMode }: ProjectLoading,
): SnapshotProjectCoverage["load"] {
  const projects = new Map<string, Promise<SnapshotProjectSet>>();
  const loadProjects = async (
    workspace: WorkspaceInspection,
    side: SnapshotSide,
    configsFrom?: WorkspaceSnapshot,
  ): Promise<SnapshotProjectSet> => {
    const { directory, inspection } = contextSnapshot(context, side);
    const project = await loadSnapshotProjectSet({
      snapshotRoot: directory,
      repositoryRoot: context.repositoryRoot,
      workspace,
      dependencies,
      jsDocParsingMode,
      ...defined({ configsFrom }),
    });
    if (dependencies !== undefined)
      await assertRequiredInstallation({
        programs: project.programs,
        repositoryRoot: context.repositoryRoot,
        inspection,
        workspace,
        dependencies,
        side,
        diagnosticMessages: context.config.reporting.messages,
      });
    return project;
  };
  const incomplete = (error: unknown, side: SnapshotSide): unknown =>
    configurationIncompleteError(error, checkId, side, operation) ?? error;
  /**
   * The last commit's configuration cannot be corrected, so its sources are
   * checked under the staged one. Problems they already had stay old.
   */
  const loadUnderStagedConfigs = async (
    workspace: WorkspaceInspection,
    error: unknown,
  ): Promise<SnapshotProjectSet> => {
    const staged = findWorkspace(
      context.targetInspection,
      workspace.relativeRoot,
    );
    if (!(error instanceof SnapshotConfigurationError) || staged === undefined)
      throw incomplete(error, "baseline");
    try {
      return await loadProjects(workspace, "baseline", {
        snapshotRoot: context.snapshots.targetDir,
        workspace: staged,
      });
    } catch (stagedError) {
      throw incomplete(stagedError, "target");
    }
  };
  return (workspace, side) => {
    const key = `${side}:${workspace.relativeRoot}`;
    let pending = projects.get(key);
    if (pending === undefined) {
      pending = loadProjects(workspace, side).catch((error: unknown) => {
        if (side === "baseline")
          return loadUnderStagedConfigs(workspace, error);
        throw incomplete(error, side);
      });
      projects.set(key, pending);
    }
    return pending;
  };
}

/** Keep project-wide diagnostics without making existing coverage debt mandatory.
 * Both sides share their loaded projects so detecting a lost include does not
 * build the baseline twice.
 */
export function createSnapshotProjectCoverage(
  context: CheckRunContext,
  checkId: "lint" | "types",
  loading: ProjectLoading = {},
): SnapshotProjectCoverage {
  const load = createProjectLoader(context, checkId, loading);
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, status }) =>
      status === "deleted" ? [] : [path],
    ),
  );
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
      const baselineWorkspace = findWorkspace(
        context.baselineInspection,
        workspace.relativeRoot,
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
