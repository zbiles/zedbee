import { randomUUID } from "node:crypto";
import type { AnalysisSourceCapture } from "../../../../core/project/source-capture.js";
import type { AnalysisSourceCaptureTransport } from "../../../../core/project/source-transport-validation.js";
import type { AnalyzerExecutionSession } from "./executor-types.js";
import type { AnalyzerJobOptions } from "./job-options.js";
import type {
  AnalyzerOwnershipHooks,
  WorkerOwnershipHooks,
} from "./ownership-hooks.js";
import type { AnalyzerRequest, AnalyzerResult } from "./protocol.js";
import type { WorkerJob } from "./worker-job.js";

/** A queued or running job, and what the executor must undo when it settles. */
export interface LocalJob extends WorkerJob {
  readonly session: LocalSession;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly retainedBytes: number;
  readonly queuedAt: number;
  cancel?: () => void;
}

/** The executor operations a session delegates to. */
export interface LocalSessionOwner {
  readonly concurrency: 1 | 2 | 4;
  readonly ownership?: AnalyzerOwnershipHooks | undefined;
  enqueue(
    session: LocalSession,
    request: AnalyzerRequest,
    options: AnalyzerJobOptions,
  ): Promise<unknown>;
  releaseSession(session: LocalSession): Promise<void>;
}

export class LocalSession implements AnalyzerExecutionSession {
  readonly executionMode = "local" as const;
  get workerCount(): 1 | 2 | 4 {
    return this.owner.concurrency;
  }
  readonly id = randomUUID();
  closed = false;
  closing?: Promise<void>;
  capture?: AnalysisSourceCapture | undefined;
  transport?: AnalysisSourceCaptureTransport | undefined;
  releaseFailure?: Error;
  readonly ownership: WorkerOwnershipHooks | undefined;
  constructor(readonly owner: LocalSessionOwner) {
    this.ownership = owner.ownership
      ? {
          acquire: (witness) => owner.ownership!.acquire(this, witness),
          release: (witness) => owner.ownership!.release(this, witness),
        }
      : undefined;
  }
  async run<R extends AnalyzerRequest>(
    request: R,
    options: AnalyzerJobOptions = {},
  ): Promise<AnalyzerResult<R>> {
    if (this.closed) throw new Error("Analyzer session is closed.");
    return this.owner.enqueue(this, request, options) as Promise<
      AnalyzerResult<R>
    >;
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      this.closing = this.owner.releaseSession(this);
    }
    return this.closing;
  }
}
