import {
  checksWhere,
  checkDefinition,
} from "../../../core/catalog/check-definitions.js";
import { isCheckId } from "../../../core/catalog/check-ids.js";
import {
  deadCodePolicyPath,
  snapshotEntryPoints,
} from "../../../core/checks/project/entry-configuration.js";
import { viteInputPathsForInspection } from "../../../core/checks/project/vite-inputs.js";
import type { PreparedCheckDispatch } from "../../check-engine/index.js";
import { selectedChangedPaths } from "../../../core/checks/project/changed-file-paths.js";
import { projectWorkspaceComparison } from "../../../core/checks/contract/workspace-comparison.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import { joinSnapshotReaders } from "../../../core/git/snapshot/work.js";
import { MANAGED_SOURCE_PATH } from "../../../core/project/source-paths.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import type { SessionDispatchContext } from "./dispatch-context.js";
import { isPythonTarget } from "./python.js";
import type { SessionRun } from "./session-run.js";

const FILE_LOCAL_CHECKS: ReadonlySet<string> = checksWhere(
  ({ unit }) => unit === "file",
);

/** The scheduled checks when each reads only its own files, else undefined. */
export function fileLocalChecks(
  prepared: PreparedCheckDispatch | undefined,
): readonly CheckId[] | undefined {
  if (prepared === undefined) return undefined;
  const checkIds = prepared.scheduledTargets
    .filter((scheduled) => !isPythonTarget(scheduled))
    .map(({ checkId }) => checkId);
  return checkIds.every((checkId) => FILE_LOCAL_CHECKS.has(checkId))
    ? [...new Set(checkIds.filter(isCheckId))]
    : undefined;
}

export async function entryCaptureInputs(
  run: SessionRun,
  dispatchContext: SessionDispatchContext,
  prepared: PreparedCheckDispatch | undefined,
): Promise<readonly (readonly string[])[]> {
  if (
    !prepared?.scheduledTargets.some(
      ({ checkId }) => checkDefinition(checkId)?.entryPoints,
    )
  )
    return [[], []];
  const { repositoryRoot } = run.options;
  const { config } = dispatchContext;
  return joinSnapshotReaders(
    [dispatchContext.baselineInspection, dispatchContext.targetInspection].map(
      async (inspection, side) => {
        const entries = await snapshotEntryPoints({
          inspection,
          config,
          repositoryRoot,
          baseline: side === 0,
        }).catch(() => []); // The adapter reports unsupported policy per check.

        return [
          deadCodePolicyPath(repositoryRoot, config),
          ...(
            await joinSnapshotReaders(
              inspection.workspaces.map((workspace) =>
                viteInputPathsForInspection(inspection, workspace, entries),
              ),
            )
          ).flat(),
        ];
      },
    ),
  );
}

export function allSourcePaths(
  inspection: RepositoryInspection,
  entryInputs: readonly string[],
): string[] {
  return [
    ...new Set([
      ...inspection.workspaces.flatMap((workspace) => workspace.sourceFiles),
      ...entryInputs,
    ]),
  ];
}

export function localSourcePaths(
  dispatchContext: SessionDispatchContext,
  inspection: RepositoryInspection,
  localChecks: readonly CheckId[],
  snapshotSide: "baseline" | "target",
): string[] {
  const sources = inspection.workspaces.flatMap(
    (workspace) => workspace.sourceFiles,
  );
  const sourceSet = new Set(sources);
  const { snapshots } = dispatchContext;
  const links = new Set(
    snapshotSide === "baseline"
      ? snapshots?.baselineSymlinkPaths
      : snapshots?.symlinkPaths,
  );
  return [
    ...new Set(
      localChecks.flatMap((checkId) => {
        const comparison = projectWorkspaceComparison(dispatchContext, checkId);
        const changed = [
          ...selectedChangedPaths(
            {
              ...comparison,
              target: {
                id: ".",
                kind: "repository",
                relativeRoot: ".",
              },
            },
            checkId,
            snapshotSide,
          ),
        ];
        if (checkDefinition(checkId)?.files === "any")
          return changed.filter((path) => !links.has(path));
        return [
          ...changed.filter(
            (path) => MANAGED_SOURCE_PATH.test(path) && sourceSet.has(path),
          ),
          ...sources.filter((path) => {
            const policy = comparison.policyForFile(
              checkId,
              path,
              snapshotSide,
            );
            return policy.severity !== "off" && policy.when === "always";
          }),
        ];
      }),
    ),
  ];
}
