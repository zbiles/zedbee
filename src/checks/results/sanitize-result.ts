import { LIMITS } from "../../settings/limits.js";
import { sanitizeScopeReason } from "../../catalog/scope-reason.js";
import { sanitizeCoverageEvidence } from "../../findings/coverage-evidence.js";
import { isGitObjectId } from "../../git/comparison/base-ref.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../catalog/supported-eslint-version.js";
import { sanitizeStructuralParseFailures } from "../structural-security/parse-failures.js";
import {
  incompleteComparisonContext,
  sanitizeComparisonContext,
} from "../project/comparison-context.js";
import {
  ATTRIBUTION_KINDS as ATTRIBUTION_KIND_LIST,
  type Attribution,
  type CheckError,
  type CheckResult,
  type Finding,
  type FormattingProvenance,
  type FormattingCoverage,
  type IncompleteDisposition,
  type SourceExcerpt,
  type SourceLocation,
} from "../../findings/types.js";
import { displayLabel, displayProse } from "../../shared/display-text.js";
import { normalizeManagedAutomaticFix } from "../../findings/attribution/fingerprint.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import {
  type ValidatedSnapshotPath,
  validateReportableSnapshotPath,
} from "../../git/snapshot/path.js";
import { sanitizeSourceLine } from "../../shared/source-line.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { sanitizeAnalyzerDiagnostic } from "./diagnostics.js";
import { isDiagnosticRedaction } from "../../findings/diagnostic-redaction.js";

const ATTRIBUTION_KINDS = new Set<Attribution["kind"]>(ATTRIBUTION_KIND_LIST);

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

function sanitizeSeverity(value: unknown): Finding["severity"] {
  if (value !== "info" && value !== "warning" && value !== "error") {
    throw new TypeError("Adapter returned an invalid finding severity");
  }
  return value;
}

function sanitizeAttributionKind(value: unknown): Attribution["kind"] {
  if (!ATTRIBUTION_KINDS.has(value as Attribution["kind"])) {
    throw new TypeError("Adapter returned an invalid attribution kind");
  }
  return value as Attribution["kind"];
}

// These exhaustive registries deliberately make a public result-contract change
// fail typechecking until this trusted-boundary copier is updated as well.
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

interface CheckResultOverrides {
  readonly checkId?: string;
  readonly target?: string;
  readonly durationMs?: number;
  readonly temporaryPath?: ValidatedSnapshotPath;
}

function sanitizeMessageRedaction(
  value: Finding["messageRedaction"],
): NonNullable<Finding["messageRedaction"]> {
  if (!isDiagnosticRedaction(value))
    throw new TypeError("Invalid message redaction");
  return { redacted: true, reasons: [...value.reasons] };
}

function sanitizeLocation(location: SourceLocation): SourceLocation {
  return {
    file: normalizeRepositoryRelativePath(location.file),
    ...(location.startLine === undefined
      ? {}
      : { startLine: location.startLine }),
    ...(location.startColumn === undefined
      ? {}
      : { startColumn: location.startColumn }),
    ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
    ...(location.endColumn === undefined
      ? {}
      : { endColumn: location.endColumn }),
  };
}

function sanitizeAttribution(attribution: Attribution): Attribution {
  const staged = attribution.staged;
  if (typeof staged !== "boolean") {
    throw new TypeError("Adapter returned an invalid attribution staged flag");
  }
  return {
    kind: sanitizeAttributionKind(attribution.kind),
    staged,
    evidence: Array.from(attribution.evidence, (evidence) =>
      displayProse(evidence, "attribution evidence"),
    ),
  };
}

function sanitizeSourceExcerpt(
  excerpt: SourceExcerpt,
  location: SourceLocation | undefined,
  secret: boolean,
): SourceExcerpt {
  const line = excerpt.line;
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    location?.startLine === undefined ||
    line !== location.startLine
  ) {
    throw new TypeError(
      "Expected source excerpt line to match the finding start line",
    );
  }

  const redacted = excerpt.redacted;
  const truncated = excerpt.truncated;
  if (typeof redacted !== "boolean" || typeof truncated !== "boolean") {
    throw new TypeError("Expected valid source excerpt flags");
  }

  if (secret) {
    return { line, redacted: true, truncated: false };
  }

  const text = excerpt.text;
  if (redacted) {
    if (text !== undefined) {
      throw new TypeError("Expected a redacted source excerpt without text");
    }
    return { line, redacted, truncated };
  }
  if (
    typeof text !== "string" ||
    Array.from(text).length > LIMITS.results.excerptCodePoints
  ) {
    throw new TypeError("Expected bounded source excerpt text");
  }
  return {
    line,
    text: sanitizeSourceLine(text),
    redacted,
    truncated,
  };
}

function sanitizeFinding(finding: Finding): Finding {
  const check = displayLabel(finding.check, "check label");
  const location =
    finding.location === undefined
      ? undefined
      : sanitizeLocation(finding.location);
  const automaticFix =
    finding.automaticFix === undefined
      ? undefined
      : normalizeManagedAutomaticFix(finding.automaticFix, check);
  return {
    id: displayLabel(finding.id, "finding id"),
    check,
    rule: displayLabel(finding.rule, "rule label"),
    severity: sanitizeSeverity(finding.severity),
    message: displayProse(finding.message, "finding message", {
      allowEmpty: true,
    }),
    ...(location === undefined ? {} : { location }),
    ...(finding.remediation === undefined
      ? {}
      : {
          remediation: displayProse(finding.remediation, "remediation", {
            allowEmpty: true,
          }),
        }),
    ...(automaticFix === undefined ? {} : { automaticFix }),
    ...(finding.sourceExcerpt === undefined
      ? {}
      : {
          sourceExcerpt: sanitizeSourceExcerpt(
            finding.sourceExcerpt,
            location,
            check === "secrets",
          ),
        }),
    ...(finding.messageRedaction === undefined
      ? {}
      : {
          messageRedaction: sanitizeMessageRedaction(finding.messageRedaction),
        }),
    attribution: sanitizeAttribution(finding.attribution),
  };
}

function normalizedPathList(paths: readonly string[]): readonly string[] {
  return Object.freeze(
    [...new Set(paths.map(normalizeRepositoryRelativePath))].sort(
      compareCodeUnits,
    ),
  );
}

function sanitizeError(
  error: CheckError,
  temporaryPath: ValidatedSnapshotPath | undefined,
): CheckError {
  if (
    error.temporaryPath !== undefined &&
    (temporaryPath === undefined || error.temporaryPath !== temporaryPath)
  ) {
    throw new TypeError("Adapter returned an untrusted temporary path");
  }
  if (
    error.comparisonParent !== undefined &&
    (error.snapshot !== "last-commit" || !isGitObjectId(error.comparisonParent))
  ) {
    throw new TypeError("Invalid merge comparison parent");
  }
  return {
    ...(error.comparisonParent === undefined
      ? {}
      : { comparisonParent: error.comparisonParent }),
    code: displayLabel(error.code, "error code"),
    ...(error.diagnostic === undefined
      ? {}
      : { diagnostic: sanitizeAnalyzerDiagnostic(error.diagnostic) }),
    message: displayProse(error.message, "error message", {
      allowEmpty: true,
    }),
    ...(error.path === undefined
      ? {}
      : { path: normalizeRepositoryRelativePath(error.path) }),
    ...(error.parseFailures === undefined
      ? {}
      : {
          parseFailures: sanitizeStructuralParseFailures(error.parseFailures),
        }),
    ...(error.paths === undefined
      ? {}
      : {
          paths: normalizedPathList(error.paths),
        }),
    ...(error.snapshot === undefined
      ? {}
      : error.snapshot === "last-commit" || error.snapshot === "staged"
        ? { snapshot: error.snapshot }
        : (() => {
            throw new TypeError("Adapter returned an invalid snapshot label");
          })()),
    ...(error.projectPaths === undefined
      ? {}
      : {
          projectPaths: normalizedPathList(error.projectPaths),
        }),
    ...(temporaryPath === undefined ? {} : { temporaryPath }),
    ...(error.remediation === undefined
      ? {}
      : {
          remediation: displayProse(error.remediation, "error remediation", {
            allowEmpty: true,
          }),
        }),
  };
}

const PROVENANCE_ENGINES = new Set(["managed", "project"]);

/** Provenance may never carry secrets, absolute paths, or engine internals. */
function sanitizeFormattingProvenance(
  value: unknown,
): readonly FormattingProvenance[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new TypeError("Adapter returned invalid formatting provenance");
  }
  return Object.freeze(
    value.map((entry) => {
      if (typeof entry !== "object" || entry === null) {
        throw new TypeError("Adapter returned invalid formatting provenance");
      }
      const record = entry as Record<string, unknown>;
      if (
        Object.keys(record).length !== 4 ||
        !PROVENANCE_ENGINES.has(String(record.engine)) ||
        typeof record.version !== "string" ||
        record.version.length === 0 ||
        record.version.length > 64 ||
        !/^[0-9][0-9a-zA-Z.\-+]*$/u.test(record.version) ||
        typeof record.projectRoot !== "string" ||
        !Array.isArray(record.configFiles) ||
        record.configFiles.length > 32 ||
        record.configFiles.some(
          (path) => typeof path !== "string" || path.length === 0,
        )
      ) {
        throw new TypeError("Adapter returned invalid formatting provenance");
      }
      return Object.freeze({
        engine: record.engine as FormattingProvenance["engine"],
        version: record.version,
        projectRoot:
          record.projectRoot === "."
            ? "."
            : displayLabel(
                normalizeRepositoryRelativePath(record.projectRoot),
                "provenance project root",
              ),
        configFiles: Object.freeze(
          record.configFiles.map((path) =>
            displayLabel(
              normalizeRepositoryRelativePath(String(path)),
              "provenance config file",
            ),
          ),
        ),
      });
    }),
  );
}

export function sanitizeFormattingCoverage(
  value: FormattingCoverage,
): FormattingCoverage {
  const count = (value: number): number => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("Invalid formatting coverage count");
    return value;
  };
  return Object.freeze({
    checkedFiles: count(value.checkedFiles),
    ignoredFiles: count(value.ignoredFiles),
    unsupportedFiles: count(value.unsupportedFiles),
  });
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
    ...(target === undefined ? {} : { target }),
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
    ...(incompleteDisposition === undefined ? {} : { incompleteDisposition }),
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

export function sanitizeEslintAnalysis(
  value: import("../../findings/types.js").EslintAnalysis,
): import("../../findings/types.js").EslintAnalysis {
  if (
    !value ||
    (value.messageNotice !== undefined &&
      value.messageNotice !== "permission-required") ||
    (value.excludedFiles !== undefined &&
      (!Number.isSafeInteger(value.excludedFiles) ||
        value.excludedFiles < 0)) ||
    value.version !== SUPPORTED_PROJECT_ESLINT_VERSION ||
    !Number.isSafeInteger(value.checkedFiles) ||
    value.checkedFiles < 0 ||
    !Number.isSafeInteger(value.ignoredFiles) ||
    value.ignoredFiles < 0 ||
    !["compared", "new-coverage"].includes(value.baseline) ||
    !["redacted", "full"].includes(value.messages)
  )
    throw new TypeError("Invalid project ESLint coverage");
  return {
    ...(value.messageNotice === undefined
      ? {}
      : { messageNotice: value.messageNotice }),
    ...(value.excludedFiles === undefined
      ? {}
      : { excludedFiles: value.excludedFiles }),
    version: value.version,
    checkedFiles: value.checkedFiles,
    ignoredFiles: value.ignoredFiles,
    baseline: value.baseline,
    messages: value.messages,
  };
}
