import { SOURCE_PATH } from "#src/core/project/source-paths.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import type { InspectionContext } from "#src/core/checks/contract/adapter.js";
import { classifyCompilerChanges } from "../change-inputs.js";
import { memoizeCompilerDecision } from "../decision-cache.js";
import { mayChangeGlobals } from "./global-changes.js";
import { mayNeedInstallation } from "./merge-installation.js";
import { listInstalledPackages } from "./installed-packages.js";
import { WorkspaceReach } from "./workspace-reach.js";

type CompilerChanges = Awaited<ReturnType<typeof classifyCompilerChanges>>;

interface ChangeReach {
  readonly changes: CompilerChanges;
  readonly reach: WorkspaceReach;
  /** The workspaces that own a changed file. */
  readonly changedOwners: ReadonlySet<string>;
}

/** A link gives a file a second path, which imports could use. */
function linksHideChanges(
  { baselineInspection, targetInspection }: InspectionContext,
  changedPaths: readonly string[],
): boolean {
  return [baselineInspection, targetInspection].some(
    ({ fileSymlinkTargets, workspaces }) =>
      fileSymlinkTargets === undefined ||
      fileSymlinkTargets.some(
        (path) => SOURCE_PATH.test(path) || changedPaths.includes(path),
      ) ||
      workspaces.some(
        ({ canonicalRelativeRoot, relativeRoot }) =>
          (canonicalRelativeRoot ?? relativeRoot) !== relativeRoot,
      ),
  );
}

/** Shared by every workspace of a scan. Undefined when any could be affected. */
const reachOfChanges = memoizeCompilerDecision(
  async (context): Promise<ChangeReach | undefined> => {
    const { lint, types } = context.config.checks;
    if (
      lint.when === "always" ||
      types.when === "always" ||
      lint.engine === "project"
    )
      return undefined;
    const changes = await classifyCompilerChanges(context);
    const changedPaths = [
      ...changes.sourcePaths,
      ...changes.localNpmInputs,
      ...changes.unclassifiedPaths,
    ];
    if (
      !changes.complete ||
      changes.requiresBroadComparison ||
      changedPaths.length === 0 ||
      linksHideChanges(context, changedPaths)
    )
      return undefined;
    let changesGlobals: Promise<boolean> | undefined;
    const changesGlobalsOnce = () =>
      (changesGlobals ??=
        changes.unclassifiedPaths.size + changes.localNpmInputs.size > 0
          ? Promise.resolve(true)
          : mayChangeGlobals(context, changes.sourcePaths));
    const reach = new WorkspaceReach(
      context.targetInspection,
      listInstalledPackages(context),
      changesGlobalsOnce,
      context.signal,
    );
    const changedOwners = new Set(
      changedPaths.map((path) => reach.ownerOf(path)),
    );
    return { changes, reach, changedOwners };
  },
);

/**
 * Whether no import can lead the workspace's project to a changed file, so its
 * compiler results are the same before and after. Answers for whole workspaces,
 * and says false when it cannot tell.
 */
export async function isIndependentOfChanges(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): Promise<boolean> {
  context.signal?.throwIfAborted();
  try {
    const found = await reachOfChanges(context);
    if (found === undefined) return false;
    const { changes, changedOwners, reach } = found;
    // Each merge parent needs a result for every workspace that shares an
    // installation. One with its own can be left out, which only matters when
    // checking it would need packages that are not installed.
    if (
      context.mergeComparison &&
      !(
        changes.separateNpmRoots.has(workspace.relativeRoot) &&
        mayNeedInstallation(context.repositoryRoot, workspace)
      )
    )
      return false;
    return !(await reach.reaches(workspace, changedOwners));
  } catch {
    context.signal?.throwIfAborted();
    return false;
  }
}
