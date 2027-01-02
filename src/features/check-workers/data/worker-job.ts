import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { JobIdentity } from "./envelope.js";
import type { AnalyzerJobOptions } from "./job-options.js";
import type { WorkerOwnershipHooks } from "./ownership-hooks.js";
import type { AnalyzerRequest } from "./protocol.js";

export type WorkerOutcome = { result: unknown } | { error: Error };

/**
 * A check that says why it could not finish, such as a syntax error, leaves its
 * worker and the results it holds as good as any other. Anything else may not.
 */
export function workerStaysUsable(error: Error): boolean {
  return (
    error instanceof CheckIncompleteError &&
    error.diagnostic?.category === "execution"
  );
}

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
