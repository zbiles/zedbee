import { defined } from "../../../shared/defined.js";
import { sanitizeComparisonContext } from "../../../core/checks/contract/comparison-context.js";
import { sanitizeEslintAnalysis } from "../../../core/checks/results/sanitize-eslint-analysis.js";
import { sanitizeFormattingCoverage } from "../../../core/checks/results/sanitize-formatting.js";
import { sanitizeCoverageEvidence } from "../../../core/findings/coverage-evidence.js";
import type {
  CheckResult,
  Finding,
  SourceExcerpt,
} from "../../../core/findings/types.js";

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
    ...defined({
      remediation: finding.remediation,
      automaticFix: finding.automaticFix,
    }),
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
    ...defined({ scopeReason: check.scopeReason }),
    checkId: check.checkId,
    ...defined({ target: check.target }),
    status: check.status,
    durationMs: check.durationMs,
    findings: Object.freeze([...findings]),
    ...(check.error === undefined
      ? {}
      : { error: Object.freeze({ ...check.error }) }),
    ...defined({
      skipReason: check.skipReason,
      incompleteDisposition: check.incompleteDisposition,
    }),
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
