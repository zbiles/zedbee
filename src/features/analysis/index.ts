export {
  indexSourceIdentity,
  type ScanSourceIdentity,
  sanitizeScanSourceIdentity,
} from "./contract/source-identity.js";
export { captureWorkingTreeComparison } from "./data/working-tree.js";
export { phaseFailure } from "./domain/analysis-failure.js";
export { withAnalysisSession } from "./domain/analysis-session.js";
export {
  type CleanupFailureDetails,
  cleanupFailureDetails,
} from "./domain/cleanup-failure-details.js";
export {
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
} from "./domain/dependencies.js";
export {
  type PolicyDecision,
  evaluatePolicy,
  scanOutcome,
} from "./domain/policy.js";
export { announceScanPhase } from "./domain/progress.js";
export type {
  AnalysisSession,
  AnalysisSessionOutcome,
  AnalysisSessionState,
} from "./domain/session.js";
export { stagedFilesFailure } from "./domain/staged-files-failure.js";
