import { hasOnlyFields } from "../../../shared/is-record.js";
import { AnalyzerJobError } from "../../../checks/results/diagnostics.js";
import { CheckIncompleteError } from "../../../checks/results/incomplete-error.js";
import {
  AnalyzerCapacityError,
  analyzerRequestRetentionBytes,
  jobFailure,
} from "../../../checks/runner/envelope.js";
import type { AnalyzerRequest } from "../../../checks/runner/protocol.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ClientOwnership } from "./client-ownership.js";
import { ByteBudget } from "./protocol.js";
import type { ServiceState } from "./state.js";
import type { ServiceConnection } from "./transport.js";

function decodeError(value: unknown): Error {
  if (!hasOnlyFields(value, ["code", "scope", "diagnostic", "incomplete"]))
    return new ServiceUnavailableError();
  if (
    value.code === "ANALYZER_CAPACITY" &&
    ["session", "job", "request"].includes(value.scope as string)
  )
    return new AnalyzerCapacityError(
      value.scope as "session" | "job" | "request",
    );
  if (value.code === "analyzer")
    return new AnalyzerJobError(value.diagnostic as any);
  if (value.code === "incomplete")
    return new CheckIncompleteError(value.incomplete as any);
  return new ServiceUnavailableError();
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly request?: AnalyzerRequest | undefined;
  readonly cleanup: () => void;
  readonly acknowledgement: boolean;
}

export class ServiceClient {
  private next = 0;
  private pending = new Map<number, Pending>();
  private readonly retained = new ByteBudget(LIMITS.service.bufferedBytes);
  private closed = false;
  private cleanup: Promise<void> | undefined;
  private readonly ownership: ClientOwnership;
  constructor(
    readonly peer: ServiceConnection,
    state: Pick<ServiceState, "lease" | "removeLease">,
  ) {
    this.ownership = new ClientOwnership(
      state,
      (eventId) => this.request("ack", { eventId }),
      () => !peer.socket.destroyed,
    );
    peer.socket.once("close", () => {
      this.closed = true;
      for (const [id, pending] of this.pending)
        if (pending.acknowledgement) {
          this.pending.delete(id);
          pending.cleanup();
          pending.reject(new ServiceUnavailableError());
        }
      // Socket loss is not tree/source cleanup. Keep all calls pending until
      // independent OS witnesses prove this client's reads have ended.
      this.cleanup = this.ownership.close();
      void this.cleanup.then(
        () => this.rejectPending(),
        () => this.rejectPending(true),
      );
    });
  }
  private rejectPending(cleanupFailed = false): void {
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(
        pending.request
          ? jobFailure(
              pending.request,
              cleanupFailed ? "cleanup" : "abnormal-exit",
            )
          : new ServiceUnavailableError(),
      );
    }
    this.pending.clear();
  }
  event(value: Record<string, unknown>): void {
    void this.ownership.accept(value).catch(() => this.peer.destroy());
  }
  receive(value: unknown): void {
    if (
      !hasOnlyFields(value, ["id", "ok", "result", "error"]) ||
      typeof value.ok !== "boolean" ||
      !Number.isSafeInteger(value.id)
    )
      throw new ServiceUnavailableError();
    const pending = this.pending.get(value.id as number);
    if (!pending) throw new ServiceUnavailableError();
    if (
      !hasOnlyFields(
        value,
        value.ok ? ["id", "ok", "result"] : ["id", "ok", "error"],
      )
    )
      throw new ServiceUnavailableError();
    const error = value.ok ? undefined : decodeError(value.error);
    this.pending.delete(value.id as number);
    pending.cleanup();
    if (value.ok) pending.resolve(value.result);
    else pending.reject(error);
  }
  request(
    op: string,
    fields: Record<string, unknown> = {},
    signal?: AbortSignal,
    request?: AnalyzerRequest,
  ): Promise<unknown> {
    if ((this.closed || this.peer.socket.destroyed) && op === "ack")
      return Promise.reject(new ServiceUnavailableError());
    if (this.closed || this.peer.socket.destroyed)
      return this.close().then(() => {
        throw request
          ? jobFailure(request, "abnormal-exit")
          : new ServiceUnavailableError();
      });
    if (this.pending.size >= 32)
      return Promise.reject(new AnalyzerCapacityError("job"));
    if (signal?.aborted)
      return Promise.reject(
        request
          ? jobFailure(request, "cancellation")
          : new ServiceUnavailableError(),
      );
    let releaseRetention: () => void;
    try {
      // Cleanup/control exchanges must remain possible while payload admission
      // is full. Pending accepted source/request objects share one byte budget.
      releaseRetention = this.retained.reserve(
        op === "run" || op === "run-measured" || op === "open"
          ? analyzerRequestRetentionBytes(fields)
          : 0,
      );
    } catch (error) {
      return Promise.reject(error);
    }
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const abort = () => {
        void this.request("cancel", { jobId: id }).catch(() =>
          this.peer.destroy(),
        );
      };
      this.pending.set(id, {
        resolve,
        reject,
        request,
        acknowledgement: op === "ack",
        cleanup: () => {
          releaseRetention();
          signal?.removeEventListener("abort", abort);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      void this.peer.send({ id, op, ...fields }).catch((error) => {
        // Encoding/admission failed synchronously before socket.write: no
        // accepted job exists and the authenticated connection remains usable.
        if (error instanceof AnalyzerCapacityError) {
          const pending = this.pending.get(id);
          this.pending.delete(id);
          pending?.cleanup();
          pending?.reject(error);
        } else this.peer.destroy();
      });
    });
  }
  async close(): Promise<void> {
    if (!this.closed)
      await new Promise<void>((resolve) => {
        this.peer.socket.once("close", resolve);
        this.peer.destroy();
      });
    await this.cleanup;
  }
  async closeSession(sessionId: string): Promise<void> {
    try {
      await this.request("close", { sessionId });
    } catch (error) {
      if (!this.closed && !this.peer.socket.destroyed) throw error;
      // Disconnect is not proof. Only successful settlement of the independent
      // process-tree and source-lease witnesses permits snapshot deletion.
      await this.close();
    }
  }
}
