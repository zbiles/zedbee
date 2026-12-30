import type { CheckTarget } from "../../core/catalog/check-target.js";
import type { WorkspaceInspection } from "../../core/project/types.js";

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
