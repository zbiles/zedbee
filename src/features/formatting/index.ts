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
export { openProjectFormatter } from "./data/project-engine.js";
export { ProjectPrettierFailureError } from "./contract/project-error.js";
export { resolveProjectPrettierInstallation } from "./data/project-installation.js";
export type { ProjectFormatterSession } from "./data/project-session.js";
export { snapshotIdentity } from "./data/project-snapshot-identity.js";
export {
  type ProjectWorkspace,
  createProjectWorkspace,
} from "./data/project-workspace.js";
export { ProjectWorkspaceLayoutError } from "./contract/workspace-layout-error.js";
export {
  discoverProjectPrettier,
  EXECUTABLE_CONFIG_EXTENSIONS,
  inspectProjectPrettierDiscovery,
  type ProjectPrettierDiscovery,
} from "./data/project-discovery.js";
