import { HOOK_UPDATE_TITLE } from "#src/features/hooks/index.js";

/** Section titles that text reports and terminal screens share. */
export const HEADINGS = Object.freeze({
  blockedPersonality: "THAT STINGS",
  allowedPersonality: "BEE-UTIFUL",
  scanIncomplete: "SCAN INCOMPLETE",
  scanPassed: "SCAN PASSED",
  scanBlocked: "SCAN BLOCKED",
  commitBlocked: "COMMIT BLOCKED",
  commitAllowed: "COMMIT ALLOWED",
  scanResult: "SCAN RESULT",
  blockingFindings: "BLOCKING FINDINGS",
  warnings: "WARNINGS",
  networkDisclosure: "NETWORK DISCLOSURE",
  disclosures: "DISCLOSURES",
  reportWarnings: "REPORT WARNINGS",
  reportMaintenance: "REPORT MAINTENANCE WARNING",
  reportDelivery: "REPORT DELIVERY WARNING",
  incompleteChecks: "INCOMPLETE CHECKS",
  skippedChecks: "SKIPPED CHECKS",
  hookUpdate: HOOK_UPDATE_TITLE,
  nextStep: "NEXT STEP",
  completeReport: "COMPLETE REPORT",
} as const);

/** Starts the line that names a saved report. */
export const REPORT_PATH_PREFIX = "Full report: ";
