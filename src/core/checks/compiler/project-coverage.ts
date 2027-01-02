import type * as ts from "typescript";
import { defined } from "#src/shared/defined.js";
import { findWorkspace } from "#src/core/project/workspace-owner.js";
import { noProjects, withBorrowedProjects } from "./borrowed-projects.js";
import { TYPESCRIPT_SOURCE } from "./paths.js";
import { contextSnapshot } from "../project/snapshot-side.js";
import type { WorkspaceSnapshot } from "./config/config.js";
import { SnapshotConfigurationError } from "./config/config-validation.js";
import { assertRequiredInstallation } from "./required-installation.js";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import type { CheckRunContext } from "../contract/adapter.js";
import type { AnalyzerOperation } from "#src/core/findings/analyzer-diagnostic.js";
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
  /** For a check that only looks at changed files, each in one project. */
  readonly changedFilesOnly?: boolean;
}

/** Loads a workspace's own projects, or only enough to have all these files. */
type LoadProjects = (
  workspace: WorkspaceInspection,
  side: SnapshotSide,
  stopAfter?: readonly string[],
) => Promise<SnapshotProjectSet>;

/** Loads the projects that a workspace has of its own. */
function createProjectLoader(
  context: CheckRunContext,
  checkId: "lint" | "types",
  { dependencies, operation = "collect", jsDocParsingMode }: ProjectLoading,
): LoadProjects {
  const loadProjects = async (
    workspace: WorkspaceInspection,
    side: SnapshotSide,
    stopAfter?: readonly string[],
    configsFrom?: WorkspaceSnapshot,
  ): Promise<SnapshotProjectSet> => {
    const { directory, inspection } = contextSnapshot(context, side);
    const project = await loadSnapshotProjectSet({
      snapshotRoot: directory,
      repositoryRoot: context.repositoryRoot,
      workspace,
      dependencies,
      jsDocParsingMode,
      ...defined({ configsFrom, stopAfter }),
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
    stopAfter?: readonly string[],
  ): Promise<SnapshotProjectSet> => {
    const staged = findWorkspace(
      context.targetInspection,
      workspace.relativeRoot,
    );
    if (!(error instanceof SnapshotConfigurationError) || staged === undefined)
      throw incomplete(error, "baseline");
    try {
      return await loadProjects(workspace, "baseline", stopAfter, {
        snapshotRoot: context.snapshots.targetDir,
        workspace: staged,
      });
    } catch (stagedError) {
      throw incomplete(stagedError, "target");
    }
  };
  return (workspace, side, stopAfter) =>
    loadProjects(workspace, side, stopAfter).catch((error: unknown) => {
      if (side === "baseline")
        return loadUnderStagedConfigs(workspace, error, stopAfter);
      throw incomplete(error, side);
    });
}

/** Loads each workspace's projects once, however many callers ask for them. */
function rememberLoads(load: LoadProjects): LoadProjects {
  const loaded = new Map<string, Promise<SnapshotProjectSet>>();
  return (workspace, side, stopAfter) => {
    const key = JSON.stringify([side, workspace.relativeRoot, stopAfter]);
    let pending = loaded.get(key);
    if (pending === undefined) {
      pending = load(workspace, side, stopAfter);
      loaded.set(key, pending);
    }
    return pending;
  };
}

/** TypeScript files that the check looks at, and which of them changed. */
function checkedFiles(
  context: CheckRunContext,
  checkId: "lint" | "types",
  workspace: WorkspaceInspection,
  side: SnapshotSide,
) {
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath === undefined ? [path] : [path, previousPath],
    ),
  );
  const all = workspace.sourceFiles.filter(
    (path) =>
      TYPESCRIPT_SOURCE.test(path) &&
      context.policyForFile(checkId, path, side).severity !== "off",
  );
  return { all, changed: all.filter((path) => changed.has(path)) };
}

/** Loads a workspace's projects, and others' for files that only those cover. */
function createCoverageLoader(
  context: CheckRunContext,
  checkId: "lint" | "types",
  loadOwn: LoadProjects,
  changedFilesOnly: boolean,
): SnapshotProjectCoverage["load"] {
  const hasConfig = (workspace: WorkspaceInspection) =>
    [
      workspace,
      findWorkspace(context.targetInspection, workspace.relativeRoot),
    ].some((each) => each !== undefined && each.tsconfigPaths.length > 0);
  return async (workspace, side) => {
    const files = checkedFiles(context, checkId, workspace, side);
    const stopAfter = changedFilesOnly ? files.changed : undefined;
    const borrowing = {
      context,
      workspace,
      side,
      load: (other: WorkspaceInspection) => loadOwn(other, side, stopAfter),
    };
    if (hasConfig(workspace)) {
      const own = await loadOwn(workspace, side, stopAfter);
      const uncovered = files.changed.filter((path) => !own.covered.has(path));
      return withBorrowedProjects(own, uncovered, borrowing);
    }
    const { directory } = contextSnapshot(context, side);
    const borrowed = await withBorrowedProjects(
      await noProjects(directory),
      stopAfter ?? files.all,
      borrowing,
    );
    // Loading its own projects says that there is no configuration.
    return borrowed.programs.length === 0 && files.changed.length > 0
      ? loadOwn(workspace, side)
      : borrowed;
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
  const load = rememberLoads(
    createCoverageLoader(
      context,
      checkId,
      rememberLoads(createProjectLoader(context, checkId, loading)),
      loading.changedFilesOnly === true,
    ),
  );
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
