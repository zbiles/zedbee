/**
 * Experimental programmatic API for Zedbee.
 *
 * The command-line interface is the supported v1 interface. These exports may
 * change between releases without the normal compatibility guarantees.
 *
 * @packageDocumentation
 * @experimental
 */
export { compareFindings, summarizeChecks } from "./findings/summarize.js";
export { CHECK_IDS, PROFILE_IDS } from "./configuration/schema.js";
export type { CheckId, ProfileId } from "./configuration/schema.js";
export { DEFAULT_CHECK_ADAPTERS } from "./checks/contract/descriptors.js";
export { runScan } from "./scan/run-scan.js";
export type { RunScanOptions } from "./scan/run-scan-options.js";

export {
  createLocalAnalyzerExecutor,
  AnalyzerCapacityError,
} from "./checks/runner/executor.js";

export type {
  AnalyzerExecutor,
  AnalyzerExecutionSession,
  AnalyzerExecutionSessionOptions,
} from "./checks/runner/executor.js";

export type { ScanReport } from "./scan/report.js";

export type {
  Attribution,
  CheckError,
  CheckResult,
  CheckStatus,
  Finding,
  RunSummary,
  Severity,
  SourceLocation,
} from "./findings/types.js";
