export type { executeScanCommand } from "./cli/command.js";
export { phaseFailure } from "./domain/analysis-failure.js";
export { withAnalysisSession } from "./domain/analysis-session.js";
export { type PolicyDecision, evaluatePolicy } from "./domain/policy.js";
export { runScan } from "./domain/run-scan.js";
export {
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
} from "./domain/session/dependencies.js";
export type { AnalysisSession } from "./domain/session/types.js";
