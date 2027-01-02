import { checkDefinition } from "#src/core/catalog/check-definitions.js";
import type { CheckTarget } from "#src/core/catalog/check-target.js";
import { resolveWorkspaceLintPolicy } from "#src/core/configuration/project-eslint.js";
import { joinSnapshotReaders } from "#src/core/git/snapshot/work.js";
import { MANAGED_SOURCE_PATH } from "#src/core/project/source-paths.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import {
  compilerInputRelevance,
  hasTypeScriptInputs,
} from "../compiler/inputs.js";
import { projectLintScopeIsNarrow } from "./project-eslint-scope.js";
import { isChangedSourceLintScope } from "./lint-scope.js";
import type { InspectionContext } from "../contract/adapter.js";
import { workspaceTarget } from "../contract/workspace-target.js";

/** Which workspaces a compiler-backed check must analyze, and why not others. */
interface CompilerWorkspaceSelection {
  readonly workspaces: readonly WorkspaceInspection[];
  readonly independentTargets: readonly CheckTarget[];
  readonly unchangedLintTargets: readonly CheckTarget[];
}

interface CompilerSelectionRequest {
  readonly checkId: "lint" | "types";
  readonly context: InspectionContext;
  readonly changed: ReadonlySet<string>;
  readonly always: boolean;
}

type Relevance = "relevant" | "independent" | "unchanged-lint" | "irrelevant";

/** Both names of every changed file, and whether any belongs to no workspace. */
interface ChangedEndpoints {
  readonly paths: ReadonlySet<string>;
  readonly unknownSource: boolean;
}

export function usesProjectEslint(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): boolean {
  return (
    resolveWorkspaceLintPolicy(
      context.filePolicyConfig ?? context.config,
      workspace,
    ).engine === "project"
  );
}

function changedEndpoints(context: InspectionContext): ChangedEndpoints {
  const paths = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath ? [path, previousPath] : [path],
    ),
  );
  const knownSources = new Set(
    [
      ...context.baselineInspection.workspaces,
      ...context.targetInspection.workspaces,
    ].flatMap(({ sourceFiles }) => sourceFiles),
  );
  const unknownSource = [...paths].some(
    (path) => MANAGED_SOURCE_PATH.test(path) && !knownSources.has(path),
  );
  return { paths, unknownSource };
}

/** True when lint reads only changed files, and none are in this workspace. */
async function hasNothingToLint(
  context: InspectionContext,
  workspace: WorkspaceInspection,
  endpoints: ChangedEndpoints,
): Promise<boolean> {
  if (endpoints.unknownSource) return false;
  const baselineFiles =
    context.baselineInspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === workspace.relativeRoot,
    )?.sourceFiles ?? [];
  if (
    [...workspace.sourceFiles, ...baselineFiles].some((path) =>
      endpoints.paths.has(path),
    )
  )
    return false;
  const policy = resolveWorkspaceLintPolicy(
    context.filePolicyConfig ?? context.config,
    workspace,
  );
  const scoped = { ...context, policy, target: workspaceTarget(workspace) };
  return policy.engine === "project"
    ? projectLintScopeIsNarrow(scoped)
    : isChangedSourceLintScope(scoped);
}

async function workspaceRelevance(
  { checkId, context, changed, always }: CompilerSelectionRequest,
  workspace: WorkspaceInspection,
  endpoints: ChangedEndpoints,
): Promise<Relevance> {
  const isLint = checkDefinition(checkId)?.compiler === "typed-rules";
  if (
    isLint &&
    !always &&
    (await hasNothingToLint(context, workspace, endpoints))
  )
    return "unchanged-lint";
  const supportsTypes = hasTypeScriptInputs(workspace);
  const hasInputs = isLint ? workspace.sourceFiles.length > 0 : supportsTypes;
  if (!hasInputs) return "irrelevant";
  if (
    always ||
    (isLint &&
      ((usesProjectEslint(context, workspace) && !context.changeSet.isEmpty) ||
        workspace.sourceFiles.some((path) => changed.has(path))))
  )
    return "relevant";
  if (!supportsTypes) return "irrelevant";
  const relevance = await compilerInputRelevance(context, workspace);
  if (relevance.relevant) return "relevant";
  return relevance.reason === "independent" ? "independent" : "irrelevant";
}

export async function selectCompilerWorkspaces(
  request: CompilerSelectionRequest,
): Promise<CompilerWorkspaceSelection> {
  const endpoints = changedEndpoints(request.context);
  const selected = await joinSnapshotReaders(
    request.context.targetInspection.workspaces.map(async (workspace) => ({
      workspace,
      relevance: await workspaceRelevance(request, workspace, endpoints),
    })),
  );
  const having = (wanted: Relevance) =>
    selected
      .filter(({ relevance }) => relevance === wanted)
      .map(({ workspace }) => workspace);
  return {
    workspaces: having("relevant"),
    independentTargets: having("independent").map(workspaceTarget),
    unchangedLintTargets: having("unchanged-lint").map(workspaceTarget),
  };
}
