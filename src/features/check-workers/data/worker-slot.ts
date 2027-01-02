import { hasOnlyFields } from "../../../shared/is-record.js";
import type { ChildProcess, Serializable } from "node:child_process";
import { existsSync } from "node:fs";
import type { AnalyzerFailureCategory } from "../../../core/findings/analyzer-diagnostic.js";
import {
  decodeWorkerResponse,
  deliverJobTiming,
  isJobTimingMs,
  jobFailure,
  matchingIdentity,
  reportJobTiming,
} from "./envelope.js";
import { stoppedJobFailure, stopWorkerTree } from "./stopped-worker.js";
import { spawnSupervisor, startMessage } from "./supervisor-process.js";
import type { WindowsJob } from "../../../core/checks/processes/windows-job.js";
import {
  workerStaysUsable,
  type WorkerJob,
  type WorkerSession,
} from "./worker-job.js";
import { WorkerTreeOwnership } from "./worker-ownership.js";

/** One supervised process connection. Scheduling and admission belong to its owner. */
export class SupervisedWorkerSlot {
  private child?: ChildProcess;
  private windowsJob?: WindowsJob;
  private workerGroup?: number;
  private readonly ownership = new WorkerTreeOwnership();
  private acknowledgingRelease = false;
  job?: WorkerJob | undefined;
  session?: WorkerSession | undefined;
  lastCheck?: string;
  stopping = false;
  readonly closed: Promise<void>;
  private finish!: () => void;
  releasing?:
    | {
        sessionId: string;
        promise: Promise<void>;
        resolve: () => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  private failure?: Error;
  private cleanupFailure?: Error;
  private response?: unknown;
  constructor(
    readonly entry: string,
    private readonly onClosed: () => void,
    private readonly onAvailable: () => void,
  ) {
    this.closed = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
  }

  private jobOrSlotFailure(
    category: AnalyzerFailureCategory,
    message: string,
  ): Error {
    return this.job
      ? jobFailure(this.job.request, category)
      : new Error(message);
  }

  private holdChildOpen(): void {
    this.child?.ref();
    this.child?.channel?.ref();
  }

  async dispatch(envelope: unknown): Promise<void> {
    if (!this.child) await this.start(envelope);
    else {
      try {
        await this.acquireOwnership();
      } catch {
        this.stop(
          this.jobOrSlotFailure("cleanup", "Analyzer ownership failed."),
        );
        return;
      }
      this.holdChildOpen();
      this.child.send(envelope as Serializable, (error) => {
        if (error) this.stopStartup();
      });
    }
  }

  private acquireOwnership(): Promise<void> {
    return this.ownership.acquire(
      this.session,
      this.workerGroup,
      () => this.stopping,
    );
  }

  private async start(envelope: unknown): Promise<void> {
    // Nothing may be awaited between this last cancellation check and the spawn:
    // a stop in between would find no supervisor to tell.
    try {
      if (!existsSync(this.entry)) throw new Error("Missing worker");
      if (process.platform === "win32") await this.openWindowsJob();
      if (this.isStartCancelled()) throw new Error("Cancelled");
    } catch {
      this.failStart();
      return;
    }
    const child = spawnSupervisor();
    this.child = child;
    child.on("error", () => this.stopStartup());
    child.on("message", (message) => this.message(message));
    child.on("close", (code, signal) => {
      void this.stopped(code, signal);
    });
    child.once("spawn", () => {
      try {
        if (child.pid === undefined) throw new Error("Missing supervisor");
        this.windowsJob?.assign(child.pid);
        child.send(startMessage(this.entry, envelope), (error) => {
          if (error) this.stopStartup();
        });
        envelope = undefined;
      } catch {
        this.stopStartup();
        child.kill("SIGKILL");
      }
    });
  }

  private async openWindowsJob(): Promise<void> {
    const jobName = this.session?.ownership
      ? this.ownership.nameWindowsJob()
      : undefined;
    this.windowsJob = (
      await import("../../../core/checks/processes/windows-job.js")
    ).createWindowsJob(jobName);
  }

  private isStartCancelled(): boolean {
    const { options, session } = this.job!;
    return this.stopping || options.signal?.aborted === true || session.closed;
  }

  /** Settles the job of a slot whose supervisor was never spawned. */
  private failStart(): void {
    const job = this.job!;
    let cleanupFailed = false;
    try {
      this.windowsJob?.close();
    } catch {
      cleanupFailed = true;
    }
    const cancelled = job.options.signal?.aborted || job.session.closed;
    job.complete({
      error: jobFailure(
        job.request,
        cleanupFailed ? "cleanup" : cancelled ? "cancellation" : "startup",
      ),
    });
    this.job = undefined;
    this.onClosed();
    this.finish();
  }

  private stopStartup(): void {
    this.stop(this.jobOrSlotFailure("startup", "Analyzer process failed."));
  }

  private message(value: unknown): void {
    if (this.stopping) {
      if (hasOnlyFields(value, ["type", "response"]) && value.type === "result")
        this.response = value.response;
      return;
    }
    if (this.acceptWorkerOwned(value)) return;
    if (hasOnlyFields(value, ["type", "response"]) && value.type === "result") {
      this.response = value.response;
      return;
    }
    if (
      !hasOnlyFields(value, ["type", "message"]) ||
      value.type !== "worker-message"
    ) {
      this.invalidResponse();
      return;
    }
    if (this.releasing) this.acceptReleased(this.releasing, value.message);
    else this.acceptJobEvent(value.message);
  }

  private invalidResponse(): void {
    this.stop(
      this.jobOrSlotFailure("invalid-response", "Invalid analyzer response."),
    );
  }

  private acceptWorkerOwned(value: unknown): boolean {
    if (
      !hasOnlyFields(value, ["type", "pid"]) ||
      value.type !== "worker-owned" ||
      !Number.isSafeInteger(value.pid) ||
      (value.pid as number) <= 0 ||
      this.workerGroup !== undefined
    )
      return false;
    this.workerGroup = value.pid as number;
    void this.acquireOwnership()
      .then(() => {
        if (!this.stopping)
          this.child!.send({ type: "ownership-ack" }, () => {});
      })
      .catch(() => this.invalidResponse());
    return true;
  }

  private acceptReleased(
    releasing: { readonly sessionId: string },
    event: unknown,
  ): void {
    if (
      this.acknowledgingRelease ||
      !hasOnlyFields(event, ["version", "type", "sessionId", "retire"]) ||
      event.version !== 1 ||
      event.type !== "released" ||
      event.sessionId !== releasing.sessionId ||
      typeof event.retire !== "boolean"
    ) {
      this.invalidResponse();
      return;
    }
    if (event.retire) {
      this.stop();
      return;
    }
    this.acknowledgingRelease = true;
    void this.ownership
      .release()
      .then(() => {
        if (this.stopping) return;
        this.session = undefined;
        const release = this.releasing!;
        this.releasing = undefined;
        this.acknowledgingRelease = false;
        this.child!.unref();
        this.child!.channel?.unref();
        release.resolve();
        this.onAvailable();
      })
      // Lost ownership ACK forbids reuse, but retirement with proven OS
      // cleanup is not itself a source-cleanup failure for another session.
      .catch(() => this.stop());
  }

  private acceptJobEvent(event: unknown): void {
    const job = this.job;
    if (!job) {
      this.invalidResponse();
      return;
    }
    if (
      matchingIdentity(event, job, "result", ["response", "workerMs"]) &&
      job.provisional === undefined
    ) {
      this.acceptResult(job, event);
      return;
    }
    if (
      matchingIdentity(event, job, "ready") &&
      job.provisional !== undefined
    ) {
      const outcome = job.provisional;
      this.job = undefined;
      job.complete(outcome);
      this.onAvailable();
      return;
    }
    this.invalidResponse();
  }

  private acceptResult(job: WorkerJob, event: Record<string, unknown>): void {
    try {
      if (event.workerMs !== undefined) {
        if (!isJobTimingMs(event.workerMs)) throw Error("Invalid timing");
        deliverJobTiming(job.options, "worker", event.workerMs);
      }
      const processingStarted = performance.now();
      job.provisional = decodeWorkerResponse(job.request, event.response);
      reportJobTiming(job.options, "result", processingStarted);
      if (
        "error" in job.provisional &&
        !workerStaysUsable(job.provisional.error)
      )
        this.stop(job.provisional.error);
    } catch {
      this.invalidResponse();
    }
  }

  stop(failure?: Error, cancelled = false): void {
    if (failure && !this.failure) this.failure = failure;
    if (this.stopping) return;
    this.stopping = true;
    this.holdChildOpen();
    if (this.child?.connected)
      this.child.send({ type: cancelled ? "cancel" : "stop" }, () => {});
  }

  private async stopped(
    code: number | null,
    signal: string | null,
  ): Promise<void> {
    if (this.releasing && !this.stopping)
      this.failure = new Error("Analyzer reset failed.");
    await this.stopOwnedTree();
    const ownershipLost = !(await this.releaseStoppedOwnership());
    this.failStoppedJob(code, signal);
    const release = this.releasing;
    const releaseFailure =
      this.cleanupFailure ?? (!ownershipLost ? this.failure : undefined);
    if (release && releaseFailure && this.session)
      this.session.releaseFailure = releaseFailure;
    this.releasing = undefined;
    this.session = undefined;
    this.onClosed();
    this.finish();
    if (release) {
      if (releaseFailure) release.reject(releaseFailure);
      else release.resolve();
    }
    this.onAvailable();
  }

  private async stopOwnedTree(): Promise<void> {
    try {
      await stopWorkerTree(this.workerGroup, this.windowsJob);
    } catch {
      this.failure = this.jobOrSlotFailure(
        "cleanup",
        "Analyzer cleanup failed.",
      );
      this.cleanupFailure = this.failure;
      if (this.session) this.session.releaseFailure = this.failure;
    }
  }

  /** False when the ownership owner vanished before acknowledging release. */
  private async releaseStoppedOwnership(): Promise<boolean> {
    try {
      // A failed native stop/query is not a healthy release. The client must
      // retain its independent group/Job witness for loss-time cleanup even
      // though this retired slot reports a cleanup error to its session.
      if (!this.cleanupFailure) await this.ownership.release();
      return true;
    } catch {
      // Actual tree cleanup above is still required even if the client vanished.
      this.ownership.abandon();
      return false;
    }
  }

  private failStoppedJob(code: number | null, signal: string | null): void {
    const job = this.job;
    if (!job) return;
    const error =
      this.failure ?? stoppedJobFailure(job, this.response, code, signal);
    job.complete({ error });
    this.job = undefined;
  }

  release(): Promise<void> {
    if (this.releasing) return this.releasing.promise;
    if (this.stopping) return this.closed;
    if (!this.session) return Promise.resolve();
    if (this.job) {
      this.stop(jobFailure(this.job.request, "cancellation"), true);
      return this.closed;
    }
    let resolve!: () => void, reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    this.releasing = { sessionId: this.session!.id, promise, resolve, reject };
    this.holdChildOpen();
    this.child!.send(
      { version: 1, type: "release", sessionId: this.session!.id },
      (error) => {
        if (error) this.stop(new Error("Analyzer release failed."));
      },
    );
    return promise;
  }

  async shutdown(): Promise<void> {
    this.stop();
    await this.closed;
    if (this.cleanupFailure) throw this.cleanupFailure;
  }
}
