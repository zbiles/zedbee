import type { Serializable } from "node:child_process";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ProjectPrettierFailureError } from "../contract/project-error.js";
import { pendingFailure, ProjectRequests } from "./project-requests.js";
import {
  formatterSession,
  type ProjectFormatterSession,
} from "./project-session.js";
import {
  awaitWorkerReady,
  type ProjectWorkerStartup,
} from "./project-startup.js";

interface OwnedWorker extends ProjectWorkerStartup {
  readonly cleanup: () => Promise<void>;
}

/** Watches one worker from its first listener to its close. */
class WorkerSupervisor {
  private readonly requests: ProjectRequests;
  private readonly exited: Promise<void>;
  /**
   * Startup cancellation and early worker death must reject the pending
   * `ready` handshake immediately; nothing waits out the startup timer.
   */
  private readonly readyAborted: Promise<void>;
  private rejectReady!: (error: ProjectPrettierFailureError) => void;

  constructor(private readonly worker: OwnedWorker) {
    const { input, child, cleanup } = worker;
    this.requests = new ProjectRequests(child, input.projectRoot, cleanup);
    this.readyAborted = new Promise<void>((_, reject) => {
      this.rejectReady = reject;
    });
    this.exited = new Promise<void>((resolveExit) => {
      child.once("exit", () => {
        this.requests.workerExited = true;
        resolveExit();
        // A dead worker must fail its pending work immediately; the caller's
        // cancellation signal governs every deadline from here on.
        this.failEverything(
          "The project formatter exited before completing its work.",
        );
      });
    });
    child.on("message", (message: unknown) => this.requests.receive(message));
  }

  async start(): Promise<ProjectFormatterSession> {
    const { signal } = this.worker.input;
    const { ready, timer } = awaitWorkerReady(this.worker);
    signal.addEventListener("abort", this.abort, { once: true });
    if (signal.aborted) this.abort();
    try {
      await Promise.race([ready, this.readyAborted]);
    } catch (error) {
      signal.removeEventListener("abort", this.abort);
      await this.worker.cleanup();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return formatterSession(this.requests, () => this.close());
  }

  private failEverything(message: string): void {
    const failure = pendingFailure(this.worker.input.projectRoot, message);
    this.requests.failAll(failure);
    this.rejectReady(new ProjectPrettierFailureError(failure));
  }

  /**
   * Cancellation ends the process tree and the owned workspace promptly,
   * including while startup is still waiting for the worker; the ready
   * handshake rejects immediately instead of waiting out its timer.
   */
  private readonly abort = (): void => {
    this.failEverything("The project formatter was cancelled.");
    void this.worker.cleanup().catch(() => undefined);
  };

  private async close(): Promise<void> {
    const { requests } = this;
    const { input, child, cleanup } = this.worker;
    if (requests.closed) return;
    requests.closed = true;
    input.signal.removeEventListener("abort", this.abort);
    requests.failAll(
      pendingFailure(
        input.projectRoot,
        "The project formatter session was closed.",
      ),
    );
    try {
      child.send({ type: "close" } as Serializable, () => {});
    } catch {
      /* Already gone. */
    }
    await this.exitWithinGrace();
    await cleanup();
  }

  private async exitWithinGrace(): Promise<void> {
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.exited,
      new Promise<void>((resolveRace) => {
        graceTimer = setTimeout(
          resolveRace,
          LIMITS.projectPrettier.closeGraceMs,
        );
      }),
    ]);
    clearTimeout(graceTimer);
  }
}

/**
 * Runs the worker from its first listener to its close. Must be called in the
 * same turn as the fork: a failed fork reports its error on the next tick.
 */
export function superviseWorker(
  worker: OwnedWorker,
): Promise<ProjectFormatterSession> {
  return new WorkerSupervisor(worker).start();
}
