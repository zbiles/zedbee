/**
 * How the name of each folder Swarm makes in the system's temporary folder
 * starts. A killed scan leaves them behind, and a later scan goes by this list
 * to remove them, so every kind belongs here.
 */
export const TEMPORARY_FOLDERS = {
  snapshot: "zedbee-snapshot-",
  selection: "zedbee-selection-",
  workingTreeDiff: "zedbee-worktree-diff-",
  python: "zedbee-python-",
  projectWorkspace: "zedbee-project-workspace-",
  duplicationConfig: "zedbee-managed-config-",
  duplicationOutput: "zedbee-managed-output-",
} as const;
