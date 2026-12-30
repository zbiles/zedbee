import { defined } from "../../shared/defined.js";
import type {
  CheckResult,
  Finding,
  IncompleteDisposition,
} from "../../core/findings/types.js";
import {
  type ValidatedSnapshotPath,
  validateReportableSnapshotPath,
} from "../../core/git/snapshot/path.js";
import { displayLabel, displayProse } from "../../shared/display-text.js";
import {
  incompleteComparisonContext,
  sanitizeComparisonContext,
} from "../project/comparison-context.js";
import { sanitizeCoverageEvidence } from "../../core/findings/coverage-evidence.js";
import { sanitizeEslintAnalysis } from "./sanitize-eslint-analysis.js";
import { sanitizeScopeReason } from "../../core/catalog/scope-reason.js";
import { sanitizeFinding } from "./sanitize-finding.js";
import { sanitizeError } from "./sanitize-error.js";
import {
  sanitizeFormattingCoverage,
  sanitizeFormattingProvenance,
} from "./sanitize-formatting.js";

function sanitizeStatus(value: unknown): CheckResult["status"] {
  if (value !== "completed" && value !== "skipped" && value !== "incomplete") {
    throw new TypeError("Adapter returned an invalid check status");
  }
  return value;
}

function sanitizeIncompleteDisposition(
  value: unknown,
  status: CheckResult["status"],
): IncompleteDisposition | undefined {
  if (value === undefined) return undefined;
  if (status !== "incomplete") {
    throw new TypeError(
      "Adapter returned an incomplete disposition for a completed check",
    );
  }
  if (value !== "block" && value !== "warn") {
    throw new TypeError("Adapter returned an invalid incomplete disposition");
  }
  return value;
}

interface CheckResultOverrides {
  readonly checkId?: string;
  readonly target?: string;
  readonly durationMs?: number;
  readonly temporaryPath?: ValidatedSnapshotPath;
}

export function sanitizeCheckResult(
  result: CheckResult,
  overrides: CheckResultOverrides = {},
): CheckResult {
  const targetValue = overrides.target ?? result.target;
  const target =
    targetValue === undefined
      ? undefined
      : displayLabel(targetValue, "result target");
  const durationMs = overrides.durationMs ?? result.durationMs;
  const status = sanitizeStatus(result.status);
  const comparison =
    result.comparisonContext ?? incompleteComparisonContext(result.error?.code);
  const incompleteDisposition = sanitizeIncompleteDisposition(
    result.incompleteDisposition,
    status,
  );
  return {
    ...(result.coverageEvidence === undefined
      ? {}
      : {
          coverageEvidence: sanitizeCoverageEvidence(result.coverageEvidence),
        }),
    ...(comparison === undefined
      ? {}
      : { comparisonContext: sanitizeComparisonContext(comparison) }),
    ...(result.eslintAnalysis === undefined
      ? {}
      : { eslintAnalysis: sanitizeEslintAnalysis(result.eslintAnalysis) }),
    ...(result.scopeReason === undefined
      ? {}
      : { scopeReason: sanitizeScopeReason(result.scopeReason) }),
    checkId: displayLabel(
      overrides.checkId ?? result.checkId,
      "result check id",
    ),
    ...defined({ target }),
    status,
    durationMs,
    findings: Array.from(result.findings, sanitizeFinding),
    ...(result.error === undefined
      ? {}
      : { error: sanitizeError(result.error, overrides.temporaryPath) }),
    ...(result.skipReason === undefined
      ? {}
      : {
          skipReason: displayProse(result.skipReason, "skip reason", {
            allowEmpty: true,
          }),
        }),
    ...defined({ incompleteDisposition }),
    ...(result.formattingCoverage === undefined
      ? {}
      : {
          formattingCoverage: sanitizeFormattingCoverage(
            result.formattingCoverage,
          ),
        }),
    ...(result.formattingProvenance === undefined
      ? {}
      : {
          formattingProvenance: sanitizeFormattingProvenance(
            result.formattingProvenance,
          ),
        }),
  };
}

/** Validates all externally sourced display strings before a renderer uses them. */
export function validateReportDisplayStrings(report: {
  readonly checks: readonly CheckResult[];
  readonly summary: { readonly findings: readonly Finding[] };
}): {
  readonly checks: readonly CheckResult[];
  readonly summaryFindings: readonly Finding[];
} {
  const checks = report.checks.map((check) => {
    const temporaryPath = check.error?.temporaryPath;
    return sanitizeCheckResult(
      check,
      temporaryPath === undefined
        ? {}
        : {
            temporaryPath: validateReportableSnapshotPath(temporaryPath),
          },
    );
  });
  const summary = sanitizeCheckResult({
    checkId: "summary",
    status: "completed",
    durationMs: 0,
    findings: report.summary.findings,
  });
  return { checks, summaryFindings: summary.findings };
}
