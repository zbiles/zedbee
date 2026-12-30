import { isInFolder } from "../../shared/repository-path.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../core/project/types.js";

/** The workspace itself and every workspace whose folder contains it. */
export function relatedWorkspaces(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
): readonly WorkspaceInspection[] {
  return inspection.workspaces.filter(({ relativeRoot }) =>
    isInFolder(relativeRoot, workspace.relativeRoot),
  );
}
