import type { JobIdentity } from "./envelope.js";
import type { AnalyzerJobOptions } from "./job-options.js";
import type { WorkerOwnershipHooks } from "./ownership-hooks.js";
import type { AnalyzerRequest } from "./protocol.js";

export type WorkerOutcome = { result: unknown } | { error: Error };

export interface WorkerSession {
  readonly id: string;
  readonly closed: boolean;
  releaseFailure?: Error;
  readonly ownership?: WorkerOwnershipHooks | undefined;
}

export interface WorkerJob extends JobIdentity {
  readonly request: AnalyzerRequest;
  readonly options: AnalyzerJobOptions;
  readonly session: WorkerSession;
  provisional?: WorkerOutcome | undefined;
  complete(outcome: WorkerOutcome): void;
}
