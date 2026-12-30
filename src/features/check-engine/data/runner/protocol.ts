import { defined } from "../../../../shared/defined.js";
import {
  checksWhere,
  checkDefinition,
} from "../../../../core/catalog/check-definitions.js";
import { sanitizeScopeReason } from "../../../../core/catalog/scope-reason.js";
import { sanitizeCoverageEvidence } from "../../../../core/findings/coverage-evidence.js";
import { type CheckFixCandidate } from "../../../../core/checks/results/fix-candidate.js";
import { FIXABLE_CHECK_IDS } from "../../../../core/catalog/fixable-checks.js";
import { sanitizeComparisonContext } from "../../../../core/checks/project/comparison-context.js";
import { sanitizeDiagnosticDetails } from "../../../../core/checks/results/diagnostic-details.js";
import { sanitizeEslintAnalysis } from "../../../../core/checks/results/sanitize-eslint-analysis.js";
import { sanitizeCheckResult } from "../../../../core/checks/results/sanitize-result.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type {
  CheckResult,
  Finding,
  Observation,
} from "../../../../core/findings/types.js";
import type { CheckObservationSet } from "../../../../core/checks/contract/adapter.js";
import { sanitizeDependencyInputManifest } from "../../../../core/checks/cache/dependency-inputs.js";
import { managedCheckMetadata } from "../../../../core/checks/contract/metadata.js";
import { normalizeObservation } from "../../../../core/findings/attribution/fingerprint.js";
import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import {
  sameCheckTarget,
  sanitizeCheckTarget,
} from "../../../../core/catalog/check-target.js";
import { sanitizeFixCandidates } from "../../../../core/checks/results/sanitize-fix-candidates.js";
import {
  formattingSettingsSchema,
  type FormattingSettings,
} from "../../../../core/configuration/checks/formatting.js";
import type { SerializedCheckContext } from "../../../../core/checks/contract/serialized-context.js";

export interface WorkingSourceInput {
  readonly file: string;
  readonly source: string;
  readonly settings: Readonly<FormattingSettings>;
}

/** Checks that load @typescript-eslint/parser inside an analyzer worker. */
export const TYPESCRIPT_PARSER_CHECK_IDS: ReadonlySet<string> = checksWhere(
  ({ typescriptParser }) => typescriptParser,
);

export type AnalyzerRequest =
  | {
      readonly version: 1;
      readonly checkId: CheckId;
      readonly operation: "collect" | "check";
      readonly context: SerializedCheckContext;
    }
  | {
      readonly version: 1;
      readonly checkId: CheckId;
      readonly operation: "planFixes";
      readonly context: SerializedCheckContext;
      readonly findings: readonly Finding[];
    }
  | {
      readonly version: 1;
      readonly checkId: "formatting";
      readonly operation: "format-working-source";
      readonly input: WorkingSourceInput;
    };

export type AnalyzerResult<R extends AnalyzerRequest> =
  R["operation"] extends "format-working-source"
    ? string
    : R["operation"] extends "planFixes"
      ? readonly CheckFixCandidate[]
      : R["operation"] extends "check"
        ? CheckResult
        : CheckObservationSet;

export const FIX_CHECKS: ReadonlySet<CheckId> = new Set(FIXABLE_CHECK_IDS);

export function validateAnalyzerRequest(request: AnalyzerRequest): void {
  if (
    !request ||
    request.version !== 1 ||
    !managedCheckMetadata(request.checkId)
  )
    throw new TypeError("Invalid analyzer request");
  const operation = request.operation;
  const attributed =
    checkDefinition(request.checkId)?.output === "attributed-result";
  if (
    !(
      ["collect", "check", "planFixes", "format-working-source"] as string[]
    ).includes(operation) ||
    (operation === "collect" && attributed) ||
    ((operation === "check" || operation === "format-working-source") &&
      !attributed) ||
    (operation === "planFixes" && !FIX_CHECKS.has(request.checkId))
  )
    throw new TypeError("Invalid analyzer operation");
  const allowed = new Set([
    "version",
    "checkId",
    "operation",
    ...(operation === "format-working-source"
      ? ["input"]
      : operation === "planFixes"
        ? ["context", "findings"]
        : ["context"]),
  ]);
  if (Object.keys(request).some((key) => !allowed.has(key)))
    throw new TypeError("Invalid analyzer request fields");
  if (operation === "format-working-source") {
    normalizeRepositoryRelativePath(request.input.file);
    if (typeof request.input.source !== "string")
      throw new TypeError("Invalid source input");
    formattingSettingsSchema.parse(request.input.settings);
    if (
      Object.keys(request.input).some(
        (key) => !["file", "source", "settings"].includes(key),
      )
    )
      throw new TypeError("Invalid source input fields");
  } else {
    const context = request.context;
    if (
      !context ||
      typeof context.repositoryRoot !== "string" ||
      !Array.isArray(context.changeSet?.files) ||
      typeof context.changeSet.isEmpty !== "boolean" ||
      !Array.isArray(context.baselineInspection?.workspaces) ||
      !Array.isArray(context.targetInspection?.workspaces) ||
      typeof context.snapshots?.baselineDir !== "string" ||
      typeof context.snapshots.targetDir !== "string" ||
      !context.config ||
      !context.filePolicyConfig
    )
      throw new TypeError("Invalid analyzer context");
    sanitizeCheckTarget(context.target);
    if (operation === "planFixes" && !Array.isArray(request.findings))
      throw new TypeError("Invalid fix inputs");
  }
}

type ContextRequest = Extract<
  AnalyzerRequest,
  { operation: "collect" | "check" }
>;

function validateCheckResult(
  request: ContextRequest,
  value: unknown,
): CheckResult {
  const sanitized = sanitizeCheckResult(value as CheckResult);
  if (sanitized.checkId !== request.checkId)
    throw new TypeError("Invalid result check");
  return sanitized;
}

/** Sanitizes each optional field that is present and leaves out the others. */
function sanitizeOptionalFields(
  input: CheckObservationSet,
): Partial<CheckObservationSet> {
  return {
    ...(input.coverageEvidence === undefined
      ? {}
      : { coverageEvidence: sanitizeCoverageEvidence(input.coverageEvidence) }),
    ...(input.comparisonContext === undefined
      ? {}
      : {
          comparisonContext: sanitizeComparisonContext(input.comparisonContext),
        }),
    ...(input.eslintAnalysis === undefined
      ? {}
      : { eslintAnalysis: sanitizeEslintAnalysis(input.eslintAnalysis) }),
    ...(input.diagnosticDetails === undefined
      ? {}
      : {
          diagnosticDetails: sanitizeDiagnosticDetails(input.diagnosticDetails),
        }),
    ...(input.scopeReason === undefined
      ? {}
      : { scopeReason: sanitizeScopeReason(input.scopeReason) }),
    ...(input.dependencyInputs === undefined
      ? {}
      : {
          dependencyInputs: sanitizeDependencyInputManifest(
            input.dependencyInputs,
          ),
        }),
    ...defined({ projectDelta: input.projectDelta }),
  };
}

function validateObservationSet(
  request: ContextRequest,
  value: unknown,
): CheckObservationSet {
  const input = value as CheckObservationSet;
  if (
    !input ||
    input.checkId !== request.checkId ||
    !Array.isArray(input.baselineObservations) ||
    !Array.isArray(input.targetObservations) ||
    (input.projectDelta !== undefined &&
      typeof input.projectDelta !== "boolean")
  )
    throw new TypeError("Invalid observations");
  const target = sanitizeCheckTarget(input.target);
  if (!sameCheckTarget(target, request.context.target))
    throw new TypeError("Invalid observation target");
  const normalize = (observation: Observation) => {
    const safe = normalizeObservation(observation);
    if (safe.check !== request.checkId)
      throw new TypeError("Invalid observation check");
    return safe;
  };
  return {
    ...sanitizeOptionalFields(input),
    checkId: input.checkId,
    target,
    baselineObservations: input.baselineObservations.map(normalize),
    targetObservations: input.targetObservations.map(normalize),
  };
}

function validateResultValue(request: AnalyzerRequest, value: unknown) {
  switch (request.operation) {
    case "format-working-source":
      if (typeof value !== "string")
        throw new TypeError("Invalid formatted source");
      return value;
    case "planFixes":
      return sanitizeFixCandidates(value as readonly CheckFixCandidate[], {
        checkId: request.checkId,
        findingIds: request.findings.map((finding) => finding.id),
      });
    case "check":
      return validateCheckResult(request, value);
    case "collect":
      return validateObservationSet(request, value);
  }
}

export function validateAnalyzerResult<R extends AnalyzerRequest>(
  request: R,
  value: unknown,
): AnalyzerResult<R> {
  return validateResultValue(request, value) as AnalyzerResult<R>;
}
