import type { CheckId } from "../catalog/check-ids.js";
export const ERROR_TYPES = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
] as const;

export interface EslintFailureDetails {
  readonly type?: (typeof ERROR_TYPES)[number];
  readonly ruleId?: string;
  readonly reason?: "rule-execution-incompatible-types";
}

export const ANALYZER_OPERATIONS = [
  "collect",
  "runLegacy",
  "planFixes",
  "format-working-source",
] as const;

export type AnalyzerOperation = (typeof ANALYZER_OPERATIONS)[number];

export const ANALYZER_FAILURE_CATEGORIES = [
  "startup",
  "execution",
  "cancellation",
  "abnormal-exit",
  "invalid-response",
  "cleanup",
] as const;

export type AnalyzerFailureCategory =
  (typeof ANALYZER_FAILURE_CATEGORIES)[number];

export interface AnalyzerDiagnostic {
  readonly checkId: CheckId;
  readonly operation: AnalyzerOperation;
  readonly category: AnalyzerFailureCategory;
  readonly snapshot?: "baseline" | "target";
  readonly engine: { readonly name: string; readonly version?: string };
  readonly exitCode?: number;
  readonly signal?: string;
  readonly failure?: EslintFailureDetails;
}
