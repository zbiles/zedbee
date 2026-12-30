import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import type {
  Attribution,
  CheckError,
  CheckResult,
  Finding,
  SourceExcerpt,
  SourceLocation,
} from "../../../../src/core/findings/types.js";

// These exhaustive registries deliberately make a public result-contract change
// fail typechecking until the trusted-boundary copier in sanitize-result.ts is updated as well.
export const PUBLIC_CHECK_RESULT_FIELDS = {
  coverageEvidence: true,
  scopeReason: true,
  comparisonContext: true,
  eslintAnalysis: true,
  checkId: true,
  target: true,
  status: true,
  durationMs: true,
  findings: true,
  error: true,
  skipReason: true,
  incompleteDisposition: true,
  formattingProvenance: true,
  formattingCoverage: true,
} as const satisfies Readonly<Record<keyof CheckResult, true>>;

export const PUBLIC_FINDING_FIELDS = {
  messageRedaction: true,
  id: true,
  check: true,
  rule: true,
  severity: true,
  message: true,
  location: true,
  remediation: true,
  automaticFix: true,
  sourceExcerpt: true,
  attribution: true,
} as const satisfies Readonly<Record<keyof Finding, true>>;

export const PUBLIC_LOCATION_FIELDS = {
  file: true,
  startLine: true,
  startColumn: true,
  endLine: true,
  endColumn: true,
} as const satisfies Readonly<Record<keyof SourceLocation, true>>;

export const PUBLIC_ATTRIBUTION_FIELDS = {
  kind: true,
  staged: true,
  evidence: true,
} as const satisfies Readonly<Record<keyof Attribution, true>>;

export const PUBLIC_SOURCE_EXCERPT_FIELDS = {
  line: true,
  text: true,
  redacted: true,
  truncated: true,
} as const satisfies Readonly<Record<keyof SourceExcerpt, true>>;

export const PUBLIC_CHECK_ERROR_FIELDS = {
  diagnostic: true,
  code: true,
  message: true,
  path: true,
  paths: true,
  snapshot: true,
  comparisonParent: true,
  projectPaths: true,
  parseFailures: true,
  temporaryPath: true,
  remediation: true,
} as const satisfies Readonly<Record<keyof CheckError, true>>;

export const PUBLIC_CHECK_TARGET_FIELDS = {
  id: true,
  kind: true,
  relativeRoot: true,
} as const satisfies Readonly<Record<keyof CheckTarget, true>>;
