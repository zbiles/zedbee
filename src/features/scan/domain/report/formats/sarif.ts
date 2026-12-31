import { defined } from "../../../../../shared/defined.js";
import { JSON_VERSION } from "../../../../../shared/json-document.js";
import { reportForComparisonRepairs } from "../comparison-repair.js";
import { validateReportDisplayStrings } from "../../../../../core/checks/results/sanitize-result.js";
import { fixCommandArguments } from "../fix-command.js";
import { compareCodeUnits } from "../../../../../shared/compare.js";
import { ZEDBEE_VERSION } from "../../../../../shared/package-version.js";
import { compareFindings } from "../../../../../core/findings/summarize.js";
import type {
  CheckError,
  CheckResult,
  Finding,
  SourceLocation,
} from "../../../../../core/findings/types.js";
import { checkLabel } from "../../../../../core/catalog/check-label.js";
import type { ScanReport } from "../../../../reports/index.js";
import { sanitizeScanSourceIdentity } from "../../../../analysis/index.js";
import { hookUpdateNotice } from "../../../../hooks/index.js";
import { checkErrorDetailFields } from "../sections/check-error-fields.js";
import { sourceIdentityFields } from "../sections/source-identity-fields.js";
import { serializeNetworkDisclosures } from "../sections/network-disclosure-fields.js";

const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const INFORMATION_URI = "https://github.com/zbiles/Zedbee";

interface SarifRule {
  readonly id: string;
  readonly shortDescription: { readonly text: string };
  readonly properties: {
    readonly checkId: string;
    readonly ruleId: string;
  };
}

interface IncompleteCheckWithError extends CheckResult {
  readonly status: "incomplete";
  readonly error: CheckError;
}

function ruleId(finding: Pick<Finding, "check" | "rule">): string {
  return `${encodeURIComponent(finding.check)}/${encodeURIComponent(finding.rule)}`;
}

function createRules(findings: readonly Finding[]): SarifRule[] {
  const findingsByRule = new Map<string, Finding>();
  for (const finding of findings) {
    const id = ruleId(finding);
    if (!findingsByRule.has(id)) findingsByRule.set(id, finding);
  }

  return [...findingsByRule]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([id, finding]) => ({
      id,
      shortDescription: {
        text: `${checkLabel(finding.check)}: ${finding.rule}`,
      },
      properties: {
        checkId: finding.check,
        ruleId: finding.rule,
      },
    }));
}

function artifactUri(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function positiveSafeInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function createRegion(
  location: SourceLocation,
): Record<string, unknown> | undefined {
  const startLine = positiveSafeInteger(location.startLine);
  if (startLine === undefined) return undefined;

  const startColumn = positiveSafeInteger(location.startColumn);
  const candidateEndLine = positiveSafeInteger(location.endLine);
  const endLine =
    candidateEndLine !== undefined && candidateEndLine >= startLine
      ? candidateEndLine
      : undefined;
  const rejectedEndLine =
    location.endLine !== undefined && endLine === undefined;
  const candidateEndColumn = positiveSafeInteger(location.endColumn);
  const sameEffectiveLine = endLine === undefined || endLine === startLine;
  const endColumn =
    candidateEndColumn !== undefined &&
    !rejectedEndLine &&
    (!sameEffectiveLine ||
      startColumn === undefined ||
      candidateEndColumn >= startColumn)
      ? candidateEndColumn
      : undefined;
  return {
    startLine,
    ...defined({ startColumn, endLine, endColumn }),
  };
}

function createLocation(
  finding: Finding,
): Record<string, unknown>[] | undefined {
  const location = finding.location;
  if (location === undefined) return undefined;
  const region = createRegion(location);
  return [
    {
      physicalLocation: {
        artifactLocation: { uri: artifactUri(location.file) },
        ...defined({ region }),
      },
    },
  ];
}

function createResult(
  finding: Finding,
  ruleIndexes: ReadonlyMap<string, number>,
  installedCliCommand?: readonly string[],
): Record<string, unknown> {
  const id = ruleId(finding);
  const locations = createLocation(finding);
  return {
    ruleId: id,
    ruleIndex: ruleIndexes.get(id),
    level: finding.severity === "error" ? "error" : "warning",
    message: { text: finding.message },
    partialFingerprints: { "zedbee/v1": finding.id },
    ...defined({ locations }),
    properties: {
      checkId: finding.check,
      ruleId: finding.rule,
      attributionKind: finding.attribution.kind,
      staged: finding.attribution.staged,
      evidence: [...finding.attribution.evidence].sort(compareCodeUnits),
      ...defined({ remediation: finding.remediation }),
      ...(finding.automaticFix === undefined
        ? {}
        : {
            "zedbee/automaticFixCommand": [
              ...fixCommandArguments(finding.automaticFix, installedCliCommand),
            ],
            "zedbee/automaticFixScope": finding.automaticFix.scope,
            "zedbee/automaticFixWrites": finding.automaticFix.writes,
            "zedbee/automaticFixStagesChanges": false,
          }),
      ...(finding.sourceExcerpt?.redacted === false
        ? {
            sourceExcerptTruncated: finding.sourceExcerpt.truncated,
            // Excerpts are sanitized display lines, not the raw source range
            // required by SARIF region.snippet (and may be truncated).
            "zedbee/sourceExcerpt": { ...finding.sourceExcerpt },
          }
        : {}),
    },
  };
}

function compareIncompleteChecks(
  left: IncompleteCheckWithError,
  right: IncompleteCheckWithError,
): number {
  return (
    compareCodeUnits(left.checkId, right.checkId) ||
    compareCodeUnits(left.error.code, right.error.code) ||
    compareCodeUnits(left.error.message, right.error.message)
  );
}

function isIncompleteCheckWithError(
  check: CheckResult,
): check is IncompleteCheckWithError {
  return check.status === "incomplete" && check.error !== undefined;
}

function createNotification(
  check: IncompleteCheckWithError,
): Record<string, unknown> {
  const error = check.error;
  return {
    descriptor: { id: error.code },
    level: check.incompleteDisposition === "warn" ? "warning" : "error",
    message: { text: error.message },
    properties: {
      checkId: check.checkId,
      errorCode: error.code,
      ...defined({
        diagnostic: error.diagnostic,
        disposition: check.incompleteDisposition,
        target: check.target,
      }),
      durationMs: check.durationMs,
      ...checkErrorDetailFields(error),
    },
  };
}

function createInvocation(
  report: ScanReport,
  checks: readonly CheckResult[],
): Record<string, unknown> {
  const source = sanitizeScanSourceIdentity(report);
  const hookUpdate = hookUpdateNotice(report);
  const notifications = checks
    .filter(isIncompleteCheckWithError)
    .sort(compareIncompleteChecks)
    .map(createNotification);
  const disclosures = serializeNetworkDisclosures(report.networkDisclosures);

  return {
    executionSuccessful: report.outcome !== "incomplete",
    startTimeUtc: report.startedAt,
    toolExecutionNotifications: notifications,
    properties: {
      schemaVersion: JSON_VERSION,
      ...defined({ hookUpdate }),
      outcome: report.outcome,
      exitCode: report.exitCode,
      ...sourceIdentityFields(source),
      changedFileCount: report.changedFileCount,
      startedAt: report.startedAt,
      durationMs: report.durationMs,
      networkDisclosures: disclosures,
    },
  };
}

export function renderSarif(report: ScanReport): string {
  report = reportForComparisonRepairs(report);
  const sanitized = validateReportDisplayStrings(report);
  const findings = [...sanitized.summaryFindings].sort(compareFindings);
  const rules = createRules(findings);
  const ruleIndexes = new Map(rules.map((rule, index) => [rule.id, index]));
  const document = {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        columnKind: "utf16CodeUnits",
        tool: {
          driver: {
            name: "Zedbee",
            semanticVersion: ZEDBEE_VERSION,
            informationUri: INFORMATION_URI,
            rules,
          },
        },
        results: findings.map((finding) =>
          createResult(finding, ruleIndexes, report.installedCliCommand),
        ),
        invocations: [createInvocation(report, sanitized.checks)],
      },
    ],
  };

  return JSON.stringify(document, null, 2);
}
