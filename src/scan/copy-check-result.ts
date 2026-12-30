import { sanitizeComparisonContext } from "../checks/project/comparison-context.js";
import { sanitizeEslintAnalysis } from "../checks/results/sanitize-eslint-analysis.js";
import { sanitizeFormattingCoverage } from "../checks/results/sanitize-formatting.js";
import { sanitizeCoverageEvidence } from "../findings/coverage-evidence.js";
import type { CheckResult, Finding, SourceExcerpt } from "../findings/types.js";

export function copyFinding(
  finding: Finding,
  sourceExcerpt: SourceExcerpt | undefined,
): Finding {
  return Object.freeze({
    id: finding.id,
    check: finding.check,
    rule: finding.rule,
    severity: finding.severity,
    message: finding.message,
    ...(finding.messageRedaction === undefined
      ? {}
      : {
          messageRedaction: {
            redacted: true as const,
            reasons: [...finding.messageRedaction.reasons],
          },
        }),
    ...(finding.location === undefined
      ? {}
      : { location: Object.freeze({ ...finding.location }) }),
    ...(finding.remediation === undefined
      ? {}
      : { remediation: finding.remediation }),
    ...(finding.automaticFix === undefined
      ? {}
      : { automaticFix: finding.automaticFix }),
    ...(sourceExcerpt === undefined
      ? {}
      : { sourceExcerpt: Object.freeze({ ...sourceExcerpt }) }),
    attribution: Object.freeze({
      ...finding.attribution,
      evidence: Object.freeze([...finding.attribution.evidence]),
    }),
  });
}

export function copyCheck(
  check: CheckResult,
  findings: readonly Finding[],
): CheckResult {
  return Object.freeze({
    ...(check.coverageEvidence === undefined
      ? {}
      : { coverageEvidence: sanitizeCoverageEvidence(check.coverageEvidence) }),
    ...(check.comparisonContext === undefined
      ? {}
      : {
          comparisonContext: sanitizeComparisonContext(check.comparisonContext),
        }),
    ...(check.eslintAnalysis === undefined
      ? {}
      : { eslintAnalysis: sanitizeEslintAnalysis(check.eslintAnalysis) }),
    ...(check.scopeReason === undefined
      ? {}
      : { scopeReason: check.scopeReason }),
    checkId: check.checkId,
    ...(check.target === undefined ? {} : { target: check.target }),
    status: check.status,
    durationMs: check.durationMs,
    findings: Object.freeze([...findings]),
    ...(check.error === undefined
      ? {}
      : { error: Object.freeze({ ...check.error }) }),
    ...(check.skipReason === undefined ? {} : { skipReason: check.skipReason }),
    ...(check.incompleteDisposition === undefined
      ? {}
      : { incompleteDisposition: check.incompleteDisposition }),
    ...(check.formattingCoverage === undefined
      ? {}
      : {
          formattingCoverage: sanitizeFormattingCoverage(
            check.formattingCoverage,
          ),
        }),
    ...(check.formattingProvenance === undefined ||
    check.formattingProvenance.length === 0
      ? {}
      : {
          formattingProvenance: Object.freeze(
            [...check.formattingProvenance].map((entry) =>
              Object.freeze({ ...entry }),
            ),
          ),
        }),
  });
}
