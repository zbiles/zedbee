import { defined } from "../../../../../shared/defined.js";
import { jsonDocument } from "../../../../../shared/json-document.js";
import { reportForComparisonRepairs } from "../comparison-repair.js";
import { localScanDiagnostics } from "../../../../../core/performance/local-scan-diagnostics.js";
import { compareFindings } from "../../../../../core/findings/summarize.js";
import type {
  CheckResult,
  Finding,
} from "../../../../../core/findings/types.js";
import type { ScanReport } from "../../../../reports/index.js";
import { validateReportDisplayStrings } from "../../../../../core/checks/results/sanitize-result.js";
import { compareCodeUnits } from "../../../../../shared/compare.js";
import { sanitizeScanSourceIdentity } from "../../../../analysis/index.js";
import { fixCommandArguments } from "../fix-command.js";
import { hookUpdateNotice } from "../../../../hooks/index.js";
import { checkErrorDetailFields } from "../sections/check-error-fields.js";
import { sourceIdentityFields } from "../sections/source-identity-fields.js";
import { serializeNetworkDisclosures } from "../sections/network-disclosure-fields.js";

function serializeFinding(
  finding: Finding,
  installedCliCommand: readonly string[] | undefined,
  includeSourceExcerpts: boolean,
): Record<string, unknown> {
  const sourceExcerpt =
    finding.sourceExcerpt === undefined ||
    (!includeSourceExcerpts && !finding.sourceExcerpt.redacted)
      ? undefined
      : {
          line: finding.sourceExcerpt.line,
          ...(!includeSourceExcerpts || finding.sourceExcerpt.text === undefined
            ? {}
            : { text: finding.sourceExcerpt.text }),
          redacted: finding.sourceExcerpt.redacted,
          truncated: finding.sourceExcerpt.truncated,
        };
  return {
    id: finding.id,
    check: finding.check,
    rule: finding.rule,
    severity: finding.severity,
    message: finding.message,
    ...(finding.messageRedaction === undefined
      ? {}
      : {
          messageRedaction: {
            redacted: finding.messageRedaction.redacted,
            reasons: [...finding.messageRedaction.reasons],
          },
        }),
    ...defined({
      location: finding.location,
      remediation: finding.remediation,
    }),
    ...(finding.automaticFix === undefined
      ? {}
      : {
          automaticFix: {
            available: true,
            command: [
              ...fixCommandArguments(finding.automaticFix, installedCliCommand),
            ],
            scope: finding.automaticFix.scope,
            writes: finding.automaticFix.writes,
            stagesChanges: false,
          },
        }),
    ...defined({ sourceExcerpt }),
    attribution: {
      kind: finding.attribution.kind,
      staged: finding.attribution.staged,
      evidence: [...finding.attribution.evidence].sort(compareCodeUnits),
    },
  };
}

function serializeCheck(
  check: CheckResult,
  installedCliCommand: readonly string[] | undefined,
  includeSourceExcerpts: boolean,
): Record<string, unknown> {
  const error =
    check.error === undefined
      ? undefined
      : {
          code: check.error.code,
          ...defined({ diagnostic: check.error.diagnostic }),
          message: check.error.message,
          ...checkErrorDetailFields(check.error),
        };
  return {
    ...defined({
      eslintAnalysis: check.eslintAnalysis,
      comparisonContext: check.comparisonContext,
    }),
    checkId: check.checkId,
    ...defined({ target: check.target, scopeReason: check.scopeReason }),
    status: check.status,
    durationMs: check.durationMs,
    findings: [...check.findings]
      .sort(compareFindings)
      .map((finding) =>
        serializeFinding(finding, installedCliCommand, includeSourceExcerpts),
      ),
    ...defined({
      error,
      skipReason: check.skipReason,
      incompleteDisposition: check.incompleteDisposition,
      formattingCoverage: check.formattingCoverage,
    }),
    ...(check.formattingProvenance === undefined ||
    check.formattingProvenance.length === 0
      ? {}
      : {
          formattingProvenance: [...check.formattingProvenance].map(
            (entry) => ({
              engine: entry.engine,
              version: entry.version,
              projectRoot: entry.projectRoot,
              configFiles: [...entry.configFiles],
            }),
          ),
        }),
  };
}

export function renderJson(
  report: ScanReport,
  { includeSourceExcerpts = true }: { includeSourceExcerpts?: boolean } = {},
): string {
  report = reportForComparisonRepairs(report);
  const sanitized = validateReportDisplayStrings(report);
  const source = sanitizeScanSourceIdentity(report);
  const diagnostics = localScanDiagnostics(report.diagnostics);
  const hookUpdate = hookUpdateNotice(report);
  return jsonDocument("scan", report.exitCode, {
    outcome: report.outcome,
    ...defined({ diagnostics, hookUpdate }),
    repositoryRoot: ".",
    ...sourceIdentityFields(source),
    changedFileCount: report.changedFileCount,
    ...(report.pythonCoverageNotice === undefined
      ? {}
      : {
          pythonCoverageNotice: {
            fileCount: report.pythonCoverageNotice.fileCount,
            reason: "runtime-not-installed",
          },
        }),
    ...(report.partlyStagedPaths === undefined
      ? {}
      : { partlyStagedPaths: [...report.partlyStagedPaths] }),
    ...defined({ changeSummary: report.changeSummary }),
    startedAt: report.startedAt,
    durationMs: report.durationMs,
    ...(report.configuredPathExclusions.length === 0
      ? {}
      : { configuredPathExclusions: report.configuredPathExclusions }),
    ...(report.appliedPathExclusions.length === 0
      ? {}
      : { appliedPathExclusions: report.appliedPathExclusions }),
    networkDisclosures: serializeNetworkDisclosures(report.networkDisclosures),
    summary: {
      passed: report.summary.passed,
      warnings: report.summary.warnings,
      failed: report.summary.failed,
      incomplete: report.summary.incomplete,
    },
    checks: [...sanitized.checks]
      .sort(
        (left, right) =>
          compareCodeUnits(left.checkId, right.checkId) ||
          compareCodeUnits(left.target ?? "", right.target ?? ""),
      )
      .map((check) =>
        serializeCheck(
          check,
          report.installedCliCommand,
          includeSourceExcerpts,
        ),
      ),
  });
}
