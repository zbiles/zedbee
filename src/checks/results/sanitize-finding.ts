import {
  ATTRIBUTION_KINDS as ATTRIBUTION_KIND_LIST,
  type Attribution,
  type Finding,
  type SourceExcerpt,
  type SourceLocation,
} from "../../findings/types.js";
import { isDiagnosticRedaction } from "../../findings/diagnostic-redaction.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { displayLabel, displayProse } from "../../shared/display-text.js";
import { LIMITS } from "../../settings/limits.js";
import { sanitizeSourceLine } from "../../shared/source-line.js";
import { normalizeManagedAutomaticFix } from "../../findings/attribution/fingerprint.js";

const ATTRIBUTION_KINDS = new Set<Attribution["kind"]>(ATTRIBUTION_KIND_LIST);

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

export function sanitizeFinding(finding: Finding): Finding {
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
