import type { DiagnosticRedactionReason } from "./diagnostic-redaction.js";
import type { AnalyzerDiagnostic } from "./analyzer-diagnostic.js";
import type { CoverageEvidence } from "./coverage-evidence.js";
import type { ScopeReason } from "../catalog/scope-reason.js";
import type { ComparisonContext } from "./comparison-context.js";
import type { SUPPORTED_PROJECT_ESLINT_VERSION } from "../catalog/supported-eslint-version.js";

export type Severity = "info" | "warning" | "error";
export type CheckStatus = "completed" | "skipped" | "incomplete";
export type IncompleteDisposition = "block" | "warn";

export interface SourceLocation {
  file: string;
  startLine?: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

export const ATTRIBUTION_KINDS = [
  "range-overlap",
  "syntax-ownership",
  "transformation-diff",
  "baseline-comparison",
  "metric-delta",
  "none",
] as const;

export interface Attribution {
  kind: (typeof ATTRIBUTION_KINDS)[number];
  staged: boolean;
  evidence: readonly string[];
}

export interface SourceExcerpt {
  readonly line: number;
  readonly text?: string;
  readonly redacted: boolean;
  readonly truncated: boolean;
}

/** Source-free guidance for a fresh managed fix operation. */
export interface ManagedAutomaticFix {
  readonly available: true;
  readonly command: readonly string[];
  readonly scope: "finding" | "working-file";
  readonly writes: "working-tree";
  readonly stagesChanges: false;
}

export interface Finding {
  readonly messageRedaction?: {
    readonly redacted: true;
    readonly reasons: readonly DiagnosticRedactionReason[];
  };
  id: string;
  check: string;
  rule: string;
  severity: Severity;
  message: string;
  location?: SourceLocation;
  remediation?: string;
  automaticFix?: ManagedAutomaticFix;
  sourceExcerpt?: SourceExcerpt;
  attribution: Attribution;
}

export interface ObservationEntity {
  readonly kind: string;
  readonly name: string;
  readonly file: string;
}

/** A syntax entity whose complete declaration span intersects staged lines. */
export interface ChangedEntity extends ObservationEntity {
  readonly startLine: number;
  readonly endLine: number;
  /** Canonical, secret-safe identity shared with matching observations. */
  readonly identity: string;
}

export interface ObservationMetric {
  readonly name: string;
  readonly value: number;
  readonly limit?: number;
}

export interface Observation {
  readonly check: string;
  readonly rule: string;
  /** Canonical, secret-safe identity supplied by the managed adapter. */
  readonly identity: string;
  /**
   * Ephemeral, non-reportable discriminator used only while pairing baseline
   * and target observations. It must never affect a public finding id.
   */
  readonly comparisonIdentity?: string;
  /**
   * What a rule with a limit counted, used only for the same pairing. An old
   * problem stays old while this does not grow.
   */
  readonly amount?: number;
  readonly severity: Severity;
  readonly message: string;
  readonly location?: SourceLocation;
  readonly entity?: ObservationEntity;
  readonly metric?: ObservationMetric;
  readonly remediation?: string;
  readonly automaticFix?: ManagedAutomaticFix;
}

export type FindingIdentityScope =
  | ({ readonly kind: "location" } & Readonly<SourceLocation>)
  | {
      readonly kind: "entity";
      readonly entityKind: string;
      readonly name: string;
      readonly file: string;
    }
  | { readonly kind: "repository" };

/** The complete, prose-free input to a stable finding fingerprint. */
export interface FindingIdentity {
  readonly check: string;
  readonly rule: string;
  readonly identity: string;
  readonly scope: FindingIdentityScope;
  readonly metricName?: string;
}

export interface StructuralParseFailure {
  readonly path: string;
  readonly snapshot: "baseline" | "staged" | "target";
  readonly line: number;
  readonly column: number;
  readonly typescriptCode?: number;
  readonly expectedToken?: string;
  readonly reason: string;
}

export interface StructuralParseFailures {
  readonly files: readonly StructuralParseFailure[];
  readonly omitted: number;
}

export interface CheckError {
  readonly parseFailures?: StructuralParseFailures;
  readonly diagnostic?: AnalyzerDiagnostic;
  code: string;
  message: string;
  path?: string;
  paths?: readonly string[];
  snapshot?: "last-commit" | "staged";
  /** Baseline commit selected for a failed merge-parent comparison. */
  comparisonParent?: string;
  projectPaths?: readonly string[];
  temporaryPath?: string;
  remediation?: string;
}

/** Engine, version, and configuration provenance for a formatting run. */
export interface FormattingProvenance {
  readonly engine: "managed" | "project";
  readonly version: string;
  readonly projectRoot: string;
  readonly configFiles: readonly string[];
}

export interface FormattingCoverage {
  readonly checkedFiles: number;
  readonly ignoredFiles: number;
  readonly unsupportedFiles: number;
}

export interface EslintAnalysis {
  readonly excludedFiles?: number;
  readonly messageNotice?: "permission-required";
  readonly version: typeof SUPPORTED_PROJECT_ESLINT_VERSION;
  readonly checkedFiles: number;
  readonly ignoredFiles: number;
  readonly baseline: "compared" | "new-coverage";
  readonly messages: "redacted" | "full";
}

export interface CheckResult {
  coverageEvidence?: CoverageEvidence;
  scopeReason?: ScopeReason;
  comparisonContext?: ComparisonContext;
  eslintAnalysis?: EslintAnalysis;
  checkId: string;
  target?: string;
  status: CheckStatus;
  durationMs: number;
  findings: readonly Finding[];
  error?: CheckError;
  skipReason?: string;
  incompleteDisposition?: IncompleteDisposition;
  /** Present when the formatting check ran through the project engine. */
  formattingProvenance?: readonly FormattingProvenance[];
  formattingCoverage?: FormattingCoverage;
}

export interface RunSummary {
  passed: number;
  warnings: number;
  failed: number;
  incomplete: number;
  findings: readonly Finding[];
}
