import { hasOnlyFields } from "../../shared/is-record.js";
import { randomUUID } from "node:crypto";
import type { AnalysisSourceSelection } from "../../project/capture-sources.js";
import { executionClassFor } from "../contract/applicability.js";
import { CaptureReservations } from "./capture-reservations.js";
import {
  AnalyzerCapacityError,
  jobFailure,
  reportJobTiming,
} from "./envelope.js";
import { JobAdmission } from "./job-admission.js";
import {
  LocalSession,
  type LocalJob,
  type LocalSessionOwner,
} from "./local-session.js";
import type { AnalyzerRequest, AnalyzerResult } from "./protocol.js";
import type { AnalyzerJobOptions } from "./run-job.js";
import {
  dispatchToSlot,
  evictIdleSlot,
  idleSlotFor,
} from "./slot-assignment.js";
import { defaultWorkerEntry } from "./supervisor-process.js";
import type { WorkerOutcome } from "./worker-job.js";
import type { AnalyzerTreeWitness } from "./worker-ownership.js";
import { SupervisedWorkerSlot } from "./worker-slot.js";

export { AnalyzerCapacityError } from "./envelope.js";
export type { AnalyzerTreeWitness } from "./worker-ownership.js";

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

/** Internal owner handoff only; never a worker/config/service request field. */
export interface AnalyzerOwnershipHooks {
  acquire(
    session: AnalyzerExecutionSession,
    witness: AnalyzerTreeWitness,
  ): Promise<void>;
  release(
    session: AnalyzerExecutionSession,
    witness: AnalyzerTreeWitness,
  ): Promise<void>;
}

function validateSessionOptions(
  options: AnalyzerExecutionSessionOptions,
): void {
  if (!hasOnlyFields(options, ["sourceSelections"]))
    throw new TypeError("Invalid analyzer session options.");
  const selections: unknown = options.sourceSelections;
  if (
    selections !== undefined &&
    (!Array.isArray(selections) ||
      selections.some(
        (selection) =>
          !hasOnlyFields(selection, ["snapshotRoot", "paths"]) ||
          typeof selection.snapshotRoot !== "string" ||
          !Array.isArray(selection.paths) ||
          selection.paths.some((path: unknown) => typeof path !== "string"),
      ))
  )
    throw new TypeError("Invalid analyzer source selections.");
}

/** Schedules every session's jobs over a bounded set of supervised workers. */
class LocalExecutor implements AnalyzerExecutor, LocalSessionOwner {
  private readonly sessions = new Set<LocalSession>();
  private readonly slots = new Set<SupervisedWorkerSlot>();
  private readonly queue: LocalJob[] = [];
  private readonly opening = new Set<Promise<void>>();
  private readonly admission = new JobAdmission();
  private readonly captures: CaptureReservations;
  private closed = false;
  private pumping = false;
  private closing?: Promise<void>;
  constructor(
    readonly concurrency: 1 | 2 | 4,
    readonly ownership?: AnalyzerOwnershipHooks,
  ) {
    this.captures = new CaptureReservations(concurrency);
  }

  async openSession(
    options: AnalyzerExecutionSessionOptions = {},
  ): Promise<AnalyzerExecutionSession> {
    if (this.closed) throw new Error("Analyzer executor is closed.");
    if (this.sessions.size >= 32) throw new AnalyzerCapacityError("session");
    validateSessionOptions(options);
    const session = new LocalSession(this);
    this.sessions.add(session);
    let finishOpening!: () => void;
    const opening = new Promise<void>((resolve) => {
      finishOpening = resolve;
    });
    this.opening.add(opening);
    try {
      if (options.sourceSelections !== undefined)
        await this.captures.attach(session, options.sourceSelections);
      if (this.closed || session.closed)
        throw new Error("Analyzer executor is closed.");
      return session;
    } catch (error) {
      await session.close();
      throw error;
    } finally {
      this.opening.delete(opening);
      finishOpening();
    }
  }

  async enqueue(
    session: LocalSession,
    request: AnalyzerRequest,
    options: AnalyzerJobOptions,
  ): Promise<unknown> {
    if (this.closed || session.closed)
      throw new Error("Analyzer session is closed.");
    if (options.signal?.aborted) throw jobFailure(request, "cancellation");
    const admitted = this.admission.admit(request);
    return new Promise((resolve, reject) => {
      const job: LocalJob = {
        session,
        sessionId: session.id,
        jobId: randomUUID(),
        ...admitted,
        options,
        resolve,
        reject,
        queuedAt: performance.now(),
        complete: (outcome) => this.settle(job, outcome),
      };
      job.cancel = () => this.cancel(job);
      options.signal?.addEventListener("abort", job.cancel, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  private cancel(job: LocalJob): void {
    const index = this.queue.indexOf(job);
    if (index >= 0) {
      this.queue.splice(index, 1);
      this.settle(job, { error: jobFailure(job.request, "cancellation") });
    } else {
      const slot = [...this.slots].find((slot) => slot.job === job);
      if (slot) slot.stop(jobFailure(job.request, "cancellation"), true);
    }
    this.pump();
  }

  private settle(job: LocalJob, outcome: WorkerOutcome): void {
    this.admission.release(job.retainedBytes);
    if (job.cancel)
      job.options.signal?.removeEventListener("abort", job.cancel);
    job.provisional = undefined;
    if ("error" in outcome) job.reject(outcome.error);
    else job.resolve(outcome.result);
  }

  private pump(): void {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    void (async () => {
      try {
        let more = true;
        while (more && !this.closed) more = await this.pumpOnce();
      } finally {
        this.pumping = false;
      }
    })().catch((error) => {
      for (const job of this.queue.splice(0))
        this.settle(job, {
          error:
            error instanceof Error
              ? error
              : new Error("Analyzer scheduling failed."),
        });
    });
  }

  /** One scheduling step; false when nothing more can be scheduled now. */
  private async pumpOnce(): Promise<boolean> {
    const networkBusy = [...this.slots].some(
      (slot) =>
        slot.job && executionClassFor(slot.job.request.checkId) === "network",
    );
    const index = this.queue.findIndex(
      (job) =>
        !networkBusy || executionClassFor(job.request.checkId) !== "network",
    );
    if (index < 0) return false;
    const job = this.queue[index]!;
    const entry = job.options.workerEntry ?? defaultWorkerEntry;
    const idle = [...this.slots].filter(
      (slot) => !slot.job && !slot.releasing && !slot.stopping,
    );
    let slot = idleSlotFor(idle, job, entry);
    if (!slot && this.slots.size < this.concurrency) slot = this.newSlot(entry);
    if (!slot) {
      const victim = idle[0];
      if (!victim) return false;
      await evictIdleSlot(victim, entry);
      return true;
    }
    this.queue.splice(index, 1);
    if (this.cancelledBeforeDispatch(job)) return true;
    reportJobTiming(job.options, "queue", job.queuedAt);
    // Observers may synchronously abort or close their owning session.
    if (this.cancelledBeforeDispatch(job)) return true;
    await dispatchToSlot(slot, job);
    return true;
  }

  /** Settle a dequeued job whose signal aborted or whose session closed. */
  private cancelledBeforeDispatch(job: LocalJob): boolean {
    if (!job.options.signal?.aborted && !job.session.closed) return false;
    this.settle(job, {
      error: jobFailure(job.request, "cancellation"),
    });
    return true;
  }

  private newSlot(entry: string): SupervisedWorkerSlot {
    const slot = new SupervisedWorkerSlot(
      entry,
      () => {
        this.slots.delete(slot);
      },
      () => this.pump(),
    );
    this.slots.add(slot);
    return slot;
  }

  async releaseSession(session: LocalSession): Promise<void> {
    for (const job of [...this.queue])
      if (job.session === session) {
        this.queue.splice(this.queue.indexOf(job), 1);
        this.settle(job, { error: jobFailure(job.request, "cancellation") });
      }
    const outcomes = await Promise.allSettled(
      [...this.slots]
        .filter((slot) => slot.session === session)
        .map((slot) => slot.release()),
    );
    try {
      await this.captures.detach(session);
    } finally {
      this.sessions.delete(session);
    }
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    if (session.releaseFailure) throw session.releaseFailure;
  }

  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      this.closing = (async () => {
        await Promise.all(this.opening);
        const sessions = await Promise.allSettled(
          [...this.sessions].map((session) => session.close()),
        );
        const slots = [...this.slots];
        const stopped = await Promise.allSettled(
          slots.map((slot) => slot.shutdown()),
        );
        const failure =
          sessions.find((outcome) => outcome.status === "rejected") ??
          stopped.find((outcome) => outcome.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      })();
    }
    return this.closing;
  }
}

export function createLocalAnalyzerExecutor(
  options: { concurrency?: 1 | 2 | 4; ownership?: AnalyzerOwnershipHooks } = {},
): AnalyzerExecutor {
  if (
    !hasOnlyFields(options, ["concurrency", "ownership"]) ||
    ![1, 2, 4].includes(options.concurrency ?? 2)
  )
    throw new TypeError("Invalid analyzer executor options.");
  if (
    options.ownership !== undefined &&
    (typeof options.ownership.acquire !== "function" ||
      typeof options.ownership.release !== "function")
  )
    throw new TypeError("Invalid analyzer ownership hooks.");
  return new LocalExecutor(options.concurrency ?? 2, options.ownership);
}
