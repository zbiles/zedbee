import type { AnalysisSourceSelection } from "../../project/capture-sources.js";
import type { AnalyzerJobOptions } from "./job-options.js";
import type { AnalyzerRequest, AnalyzerResult } from "./protocol.js";

export interface AnalyzerExecutionSession {
  readonly executionMode?: "local" | "service";
  readonly workerCount?: 1 | 2 | 4;
  run<R extends AnalyzerRequest>(
    request: R,
    options?: AnalyzerJobOptions,
  ): Promise<AnalyzerResult<R>>;
  close(): Promise<void>;
}

export interface AnalyzerExecutionSessionOptions {
  readonly sourceSelections?: readonly AnalysisSourceSelection[];
}

export interface AnalyzerExecutor {
  /** Optional source-free preparation; the caller still owns close before open. */
  prepare?(): void;
  openSession(
    options?: AnalyzerExecutionSessionOptions,
  ): Promise<AnalyzerExecutionSession>;
  close(): Promise<void>;
}
