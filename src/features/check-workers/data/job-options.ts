export interface AnalyzerJobOptions {
  readonly signal?: AbortSignal;
  /** Internal test entry injection; never populated by config, CLI or service. */
  readonly workerEntry?: string;
  readonly onTiming?: (
    kind: "queue" | "worker" | "result",
    durationMs: number,
  ) => void;
}
