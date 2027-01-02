export interface ComparisonContext {
  readonly version: 1;
  readonly status: "comparable" | "environment-incomplete" | "unverified";
  readonly reason:
    | "captured-inputs"
    | "required-installation-unavailable"
    | "inputs-changed"
    | "unsupported-inputs";
  readonly swarmVersion: string;
  readonly analyzerVersion: string;
  readonly analyzerRevision: "comparison-context-v1";
}
