import type {
  AnalyzerExecutionSession,
  AnalyzerExecutionSessionOptions,
  AnalyzerExecutor,
} from "../../../checks/runner/executor-types.js";
import type { AnalyzerJobOptions } from "../../../checks/runner/job-options.js";
import { hasOnlyFields } from "../../../shared/is-record.js";
import { analyzerRequestRetentionBytes } from "../../../checks/runner/envelope.js";
import {
  type AnalyzerRequest,
  type AnalyzerResult,
  validateAnalyzerRequest,
  validateAnalyzerResult,
} from "../../../checks/runner/protocol.js";
import { recordPerformance } from "../../../core/performance/scan-performance.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { HEX, throwFirstRejection } from "./protocol.js";

/** Closing must settle independent tree/lease witnesses before resolving. */
interface ServiceSessionConnection {
  request(
    op: string,
    fields?: Record<string, unknown>,
    signal?: AbortSignal,
    request?: AnalyzerRequest,
  ): Promise<unknown>;
  closeSession(sessionId: string): Promise<void>;
  close(): Promise<void>;
}

interface MeasuredReply {
  readonly result: unknown;
  readonly timings: readonly {
    readonly kind: "queue" | "worker" | "result";
    readonly durationMs: number;
  }[];
}

function isMeasuredReply(value: unknown): value is MeasuredReply {
  return (
    hasOnlyFields(value, ["result", "timings"]) &&
    Array.isArray(value.timings) &&
    value.timings.length <= 3 &&
    value.timings.every(
      (timing: unknown) =>
        hasOnlyFields(timing, ["kind", "durationMs"]) &&
        ["queue", "worker", "result"].includes(timing.kind as string) &&
        typeof timing.durationMs === "number" &&
        Number.isSafeInteger(timing.durationMs) &&
        timing.durationMs >= 0 &&
        timing.durationMs <= 604800000,
    )
  );
}

class ServiceSession implements AnalyzerExecutionSession {
  readonly executionMode = "service";
  private released = false;
  private release: Promise<void> | undefined;

  constructor(
    private readonly client: ServiceSessionConnection,
    private readonly sessionId: string,
    private readonly owner: {
      isClosed(): boolean;
      forget(session: ServiceSession): void;
    },
  ) {}

  async run<R extends AnalyzerRequest>(
    request: R,
    options: AnalyzerJobOptions = {},
  ): Promise<AnalyzerResult<R>> {
    if (this.released || this.owner.isClosed())
      throw new ServiceUnavailableError();
    const { signal, onTiming } = options;
    if (!hasOnlyFields(options, ["signal", "onTiming"]))
      throw new ServiceUnavailableError();
    analyzerRequestRetentionBytes(request);
    const captured = structuredClone(request);
    validateAnalyzerRequest(captured);
    const serviceStarted = performance.now();
    const response = await this.client.request(
      onTiming === undefined ? "run" : "run-measured",
      { sessionId: this.sessionId, request: captured },
      signal,
      captured,
    );
    recordPerformance({
      checkId: request.checkId,
      kind: "service",
      durationMs: performance.now() - serviceStarted,
    });
    if (onTiming === undefined)
      return validateAnalyzerResult(captured, response);
    if (!isMeasuredReply(response)) throw new ServiceUnavailableError();
    const result = validateAnalyzerResult(captured, response.result);
    for (const timing of response.timings) {
      try {
        onTiming(timing.kind, timing.durationMs);
      } catch {}
    }
    return result;
  }

  close(): Promise<void> {
    if (!this.release) {
      this.released = true;
      this.release = this.client.closeSession(this.sessionId).then(() => {
        this.owner.forget(this);
      });
    }
    return this.release;
  }
}

class ServiceExecutor implements AnalyzerExecutor {
  private readonly sessions = new Set<ServiceSession>();
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(private readonly client: ServiceSessionConnection) {}

  async openSession(
    options: AnalyzerExecutionSessionOptions = {},
  ): Promise<AnalyzerExecutionSession> {
    if (this.closed) throw new ServiceUnavailableError();
    analyzerRequestRetentionBytes(options);
    if (!hasOnlyFields(options, ["sourceSelections"]))
      throw new ServiceUnavailableError();
    const result = await this.client.request("open", { options });
    if (
      !hasOnlyFields(result, ["sessionId"]) ||
      typeof result.sessionId !== "string" ||
      !HEX.test(result.sessionId)
    )
      throw new ServiceUnavailableError();
    const session = new ServiceSession(this.client, result.sessionId, {
      isClosed: () => this.closed,
      forget: (closed) => this.sessions.delete(closed),
    });
    this.sessions.add(session);
    if (this.closed) {
      await session.close();
      throw new ServiceUnavailableError();
    }
    return session;
  }

  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      this.closing = this.closeSessions();
    }
    return this.closing;
  }

  private async closeSessions(): Promise<void> {
    try {
      const results = await Promise.allSettled(
        [...this.sessions].map((session) => session.close()),
      );
      throwFirstRejection(results);
    } finally {
      await this.client.close();
    }
  }
}

export function executorForConnection(
  client: ServiceSessionConnection,
): AnalyzerExecutor {
  return new ServiceExecutor(client);
}
