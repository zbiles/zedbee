import { checkDefinition } from "#src/core/catalog/check-definitions.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import {
  IGNORED_DIRECTORY_SET,
  TOOL_DIRECTORY_SET,
} from "#src/core/files/ignored-directories.js";
import {
  MANAGED_SOURCE_PATH,
  MANAGED_TYPESCRIPT_PATH,
} from "#src/core/project/source-paths.js";
import { workspaceContainsFile } from "#src/core/project/workspace-owner.js";
import { compareCodeUnits } from "#src/shared/compare.js";
import { workspaceComparisonFilePolicy } from "../contract/workspace-comparison.js";
import type {
  CheckApplicability,
  InspectionContext,
} from "../contract/adapter.js";

type FilePolicy = ReturnType<typeof workspaceComparisonFilePolicy>;

function isInside(folders: ReadonlySet<string>, path: string): boolean {
  return path
    .split("/")
    .slice(0, -1)
    .some((part) => folders.has(part));
}

function supportedSource(checkId: CheckId): RegExp {
  return checkDefinition(checkId)?.compiler === "program"
    ? MANAGED_TYPESCRIPT_PATH
    : MANAGED_SOURCE_PATH;
}

/** Changed source the check would analyze if some workspace contained it. */
function changedPathsOutsideWorkspaces(
  checkId: CheckId,
  context: InspectionContext,
  policyForFile: FilePolicy,
): readonly string[] {
  const { unownedSourceFiles, workspaces } = context.targetInspection;
  const unowned = new Set(unownedSourceFiles ?? []);
  const supported = supportedSource(checkId);
  return [...context.changeSet.files.values()]
    .filter(
      ({ path, status }) =>
        status !== "deleted" &&
        (workspaces.length === 0 || unowned.has(path)) &&
        supported.test(path) &&
        !isInside(IGNORED_DIRECTORY_SET, path) &&
        policyForFile(checkId, path, "target").severity !== "off",
    )
    .map(({ path }) => path)
    .sort(compareCodeUnits);
}

function hadBaselineOwner(context: InspectionContext, path: string): boolean {
  const previousPath = context.changeSet.files.get(path)?.previousPath ?? path;
  return context.baselineInspection.workspaces.some((workspace) =>
    [workspace.relativeRoot, workspace.canonicalRelativeRoot].some(
      (root) => root !== undefined && workspaceContainsFile(root, previousPath),
    ),
  );
}

/** True when leaving the file out would hide coverage the user relies on. */
function losesCoverage(
  checkId: CheckId,
  context: InspectionContext,
  policyForFile: FilePolicy,
  path: string,
): boolean {
  const policy = policyForFile(checkId, path, "target");
  return (
    context.targetInspection.workspaces.length === 0 ||
    hadBaselineOwner(context, path) ||
    policy.when === "always" ||
    ("typeInformation" in policy &&
      policy.typeInformation === "required" &&
      MANAGED_TYPESCRIPT_PATH.test(path))
  );
}

/**
 * Changed source in folders such as build and generated, which are taken to
 * hold output. They can hold handwritten code too, so skipping it is reported.
 */
export function changedPathsInOutputFolders(
  checkId: CheckId,
  context: InspectionContext,
): readonly string[] {
  const policyForFile = workspaceComparisonFilePolicy(context);
  const supported = supportedSource(checkId);
  return [...context.changeSet.files.values()]
    .filter(
      ({ path, status }) =>
        status !== "deleted" &&
        supported.test(path) &&
        isInside(IGNORED_DIRECTORY_SET, path) &&
        !isInside(TOOL_DIRECTORY_SET, path) &&
        policyForFile(checkId, path, "target").severity !== "off",
    )
    .map(({ path }) => path)
    .sort(compareCodeUnits);
}

/** Sorts changed source no workspace contains into lost and merely unowned. */
export function uncoveredChanges(
  checkId: CheckId,
  context: InspectionContext,
): Pick<CheckApplicability, "uncoveredPaths" | "unownedPaths"> {
  const policyForFile = workspaceComparisonFilePolicy(context);
  const uncoveredPaths: string[] = [];
  const unownedPaths: string[] = [];
  for (const path of changedPathsOutsideWorkspaces(
    checkId,
    context,
    policyForFile,
  ))
    (losesCoverage(checkId, context, policyForFile, path)
      ? uncoveredPaths
      : unownedPaths
    ).push(path);
  return {
    ...(uncoveredPaths.length ? { uncoveredPaths } : {}),
    ...(unownedPaths.length ? { unownedPaths } : {}),
  };
}
