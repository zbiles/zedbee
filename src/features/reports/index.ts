export {
  type ChangeSummary,
  summarizeChanges,
} from "./domain/change-summary.js";
export {
  type DiagnosticEntry,
  type DiagnosticTimings,
  SNAPSHOT_CLEANUP_WARNING,
  timeCommandStage,
  writeCommandDiagnostics,
} from "./domain/command-diagnostics.js";
export {
  repairFindingForMode,
  reportForComparisonRepairs,
} from "./domain/comparison-repair.js";
export { renderJson } from "./domain/formats/json.js";
export { renderSarif } from "./domain/formats/sarif.js";
export { renderText } from "./domain/formats/text.js";
export { HEADINGS, REPORT_PATH_PREFIX } from "./domain/headings.js";
export { selectOutputFormat, signalExitCode } from "./domain/output-format.js";
export {
  type PreparePresentationOptions,
  type TerminalPresentation,
  prepareTerminalPresentation,
} from "./domain/presentation.js";
export {
  opaqueTemporaryReportPath,
  validateTemporaryReportPath,
} from "./data/report-path.js";
export {
  type ReportingSurface,
  type RequestedOutputFormat,
  type SourceExcerptOverride,
  shouldIncludeSourceExcerpts,
  shouldPersistSourceExcerpts,
} from "./domain/reporting-options.js";
export {
  type NetworkDisclosure,
  PRECONFIGURATION_PRESENTATION_POLICY,
  type ScanPresentationPolicy,
  type ScanReport,
} from "./domain/scan-report.js";
export {
  type ReportCalloutLine,
  buildReportCallouts,
} from "./domain/sections/callouts.js";
export {
  allowedScanDetail,
  blockedFindingLines,
  broadScopeSummaries,
  checkCoverage,
  coverageLine,
  noCompletedChecksText,
  rangeCoverageSummaries,
  scanOutcomeDetail,
  scanOutcomeHeading,
  scanResultCountLine,
  skippedCheckSummaries,
} from "./domain/sections/check-coverage.js";
export { findingCheckLabel } from "./domain/sections/check-label.js";
export {
  type IncompleteCheckPresentation,
  presentIncompleteChecks,
} from "./domain/sections/incomplete-checks.js";
export { networkDisclosureSentence } from "./domain/sections/network-disclosure.js";
export {
  managedFixGuidanceLines,
  nextStepsLines,
} from "./domain/sections/next-steps.js";
export { partialStagingLines } from "./domain/sections/partial-staging.js";
export { projectEslintNotices } from "./domain/sections/project-eslint-notices.js";
export { pythonCoverageNotices } from "./domain/sections/python-coverage.js";
export { buildScanResultSections } from "./domain/sections/result-sections.js";
export { SCAN_PHASE_LABELS } from "./domain/sections/scan-phase-labels.js";
export {
  emptyChangesCopy,
  emptyStagedGuidance,
  scanSourceIdentityLine,
  selectedChangesLine,
} from "./domain/sections/source-identity.js";
export {
  type ScanSourceIdentity,
  indexSourceIdentity,
  sanitizeScanSourceIdentity,
} from "./domain/source-mode.js";
export {
  deliverDashboard,
  useStaticDashboard,
} from "./domain/static-dashboard.js";
export type {
  ReportMaintenanceWarning,
  TemporaryReportResult,
  TemporaryReportStore,
} from "./data/temporary/common.js";
export { createTemporaryReportStore } from "./data/temporary/store.js";
