import type { CheckTarget } from "#src/core/catalog/check-target.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";

export const REPOSITORY_TARGET: CheckTarget = Object.freeze({
  id: ".",
  kind: "repository",
  relativeRoot: ".",
});

export const workspaceTarget = (
  workspace: WorkspaceInspection,
): CheckTarget => ({
  id: workspace.relativeRoot,
  kind: "workspace",
  relativeRoot: workspace.relativeRoot,
});
