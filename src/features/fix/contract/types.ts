import type { AnalyzerDiagnostic } from "../../../core/findings/analyzer-diagnostic.js";
import type { CheckFixCandidate } from "../../../core/checks/contract/fix-candidate.js";
import type { FixableCheckId } from "../../../core/catalog/fixable-checks.js";

export interface FixPlanItem {
  readonly checkId: FixableCheckId;
  readonly file: string;
  readonly findingIds: readonly string[];
  readonly scope: "finding" | "working-file";
  /** Exact edit count, or one for a whole-file formatting action. */
  readonly fixes: number;
  readonly blocking: number;
  readonly warnings: number;
  readonly status: "applicable" | "skipped";
  /** Source-free explanation required when status is skipped. */
  readonly reason?: string;
}

export interface FixPlanSummary {
  readonly fixes: number;
  readonly files: number;
  readonly blocking: number;
  readonly warnings: number;
  readonly skipped: number;
}

export interface FixPlanFile {
  readonly path: string;
  /** Individual exact edits plus at most one formatting action. */
  readonly fixes: number;
  readonly applicableFixes: number;
  readonly skippedFixes: number;
  readonly status: "applicable" | "partial" | "skipped";
  readonly reasons: readonly string[];
  readonly hasUnstagedChanges: boolean;
}

export interface FixPlanCheckIssue {
  readonly diagnostic?: AnalyzerDiagnostic;
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly remediation?: string;
}

export interface FixPlanCheck {
  readonly checkId: FixableCheckId;
  readonly status: "completed" | "incomplete" | "not-applicable";
  /** Trustworthy actions contributed by completed executions of this check. */
  readonly fixes: number;
  readonly issues: readonly FixPlanCheckIssue[];
  readonly reason?: string;
}

/** A source-free, JSON-safe summary of a fresh staged fix analysis. */
export interface FixPlan {
  readonly target: "index";
  readonly selectedChecks: readonly FixableCheckId[];
  /** One or more incomplete selected checks produce partial status 1. */
  readonly exitCode: 0 | 1 | 2;
  readonly checks: readonly FixPlanCheck[];
  readonly summary: FixPlanSummary;
  readonly files: readonly FixPlanFile[];
  readonly items: readonly FixPlanItem[];
}

/**
 * Private execution material deliberately kept out of `FixPlan` serializers.
 * Consumers may use it only in the same process that performed the analysis.
 */
export interface WorkingFilePreview {
  readonly path: string;
  readonly sha256: string;
  readonly content: string;
  readonly mode: number;
  readonly hasUnstagedChanges: boolean;
}

export interface PreparedFixPlan {
  readonly hasStagedChanges: boolean;
  readonly publicPlan: FixPlan;
  readonly repositoryRoot: string;
  readonly candidates: readonly CheckFixCandidate[];
  readonly workingFiles: ReadonlyMap<string, WorkingFilePreview>;
  readonly temporaryReportMaxAgeMs: number;
}

type FixIssueKind = "conflict" | "stale" | "write" | "format";

export interface FixIssue {
  readonly diagnostic?: AnalyzerDiagnostic;
  readonly kind: FixIssueKind;
  readonly file: string;
  readonly checkIds: readonly FixableCheckId[];
  readonly message: string;
  readonly remediation: string;
}

export interface FixResult {
  readonly exitCode: 0 | 1;
  readonly appliedFixes: number;
  readonly changedFiles: readonly string[];
  readonly unchangedFiles: readonly string[];
  readonly issues: readonly FixIssue[];
}
