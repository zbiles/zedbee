import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";

/** The workspace itself and every workspace whose folder contains it. */
export function relatedWorkspaces(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
): readonly WorkspaceInspection[] {
  return inspection.workspaces.filter(
    ({ relativeRoot }) =>
      relativeRoot === "." ||
      relativeRoot === workspace.relativeRoot ||
      workspace.relativeRoot.startsWith(`${relativeRoot}/`),
  );
}
