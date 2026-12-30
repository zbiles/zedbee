/** Loads the analyzer only when a worker runs this check. */
export async function loadFormattingAdapter() {
  return (await import("./domain/adapter.js")).prettierAdapter;
}
export {
  formattingTransformationRanges,
  intersectRanges,
} from "./data/format-diff.js";
export {
  ImportCaptureError,
  type ImportCaptureProvenance,
  readBoundedImportFile,
} from "./data/project-import-capture.js";
export {
  type ProjectPrettierPermit,
  ProjectPrettierTrustRollbackError,
  persistProjectPrettierTrust,
  readProjectPrettierTrust,
  requireProjectPrettierTrust,
  restoreProjectPrettierTrust,
  revokeProjectPrettierTrust,
} from "./data/project-trust.js";
export { addFormattingForExactCandidates } from "./domain/fix-provider.js";
export { formattingRequirements } from "./domain/formatting-requirements.js";
export { openProjectFormatter } from "./domain/project-engine.js";
export { ProjectPrettierFailureError } from "./domain/project-error.js";
export { resolveProjectPrettierInstallation } from "./domain/project-installation.js";
export type { ProjectFormatterSession } from "./domain/project-session.js";
export { snapshotIdentity } from "./domain/project-snapshot-identity.js";
export {
  isProjectPrettierVersionAccepted,
  manifestPrettierDeclaration,
} from "./domain/project-version.js";
export {
  type ProjectWorkspace,
  createProjectWorkspace,
} from "./domain/project-workspace.js";
export { ProjectWorkspaceLayoutError } from "./domain/workspace-layout-error.js";
