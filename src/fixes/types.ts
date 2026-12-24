import {
  type FixableCheckId,
  type CheckFixCandidate,
} from "../checks/fix-candidate.js";
import type { FormattingSettings } from "../config/settings/formatting.js";
import type { FormattingFixSelection } from "../checks/prettier/project-types.js";

/** Number of file actions the interactive confirmation can show at once. */
export const FIX_PLAN_FILE_SUMMARY_LIMIT = 12;

export interface FixPlanItem {
  readonly checkId: FixableCheckId;
  readonly file: string;
  readonly findingIds: readonly string[];
  readonly scope: "finding" | "working-file";
  /** Exact edit count, or one for a whole-file formatting action. */
  readonly fixes?: number;
  readonly blocking: number;
  readonly warnings: number;
  /** Present on freshly built plans; optional only for private legacy fixtures. */
  readonly status?: "applicable" | "skipped";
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
  /** Present on freshly built plans; optional only for private legacy fixtures. */
  readonly applicableFixes?: number;
  readonly skippedFixes?: number;
  readonly status?: "applicable" | "partial" | "skipped";
  readonly reasons?: readonly string[];
  readonly hasUnstagedChanges: boolean;
}

export interface FixPlanCheckIssue {
  readonly diagnostic?: import("../core/analyzer-diagnostic.js").AnalyzerDiagnostic;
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
  readonly schemaVersion: 1;
  readonly target: "index";
  readonly selectedChecks: readonly FixableCheckId[];
  /** One or more incomplete selected checks produce partial status 1. */
  readonly exitCode: 0 | 1 | 2;
  /** Present on freshly built plans; optional only for private legacy fixtures. */
  readonly checks?: readonly FixPlanCheck[];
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
  readonly publicPlan: FixPlan;
  readonly repositoryRoot: string;
  readonly candidates: readonly CheckFixCandidate[];
  readonly workingFiles: ReadonlyMap<string, WorkingFilePreview>;
  readonly temporaryReportMaxAgeMs: number;
}

export type FixIssueKind = "conflict" | "stale" | "write" | "format";

export interface FixIssue {
  readonly diagnostic?: import("../core/analyzer-diagnostic.js").AnalyzerDiagnostic;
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
