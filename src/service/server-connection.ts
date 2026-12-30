import { hasOnlyFields } from "../shared/is-record.js";
import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import { AnalyzerJobError } from "../checks/results/diagnostics.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../checks/results/incomplete-error.js";
import {
  AnalyzerCapacityError,
  analyzerRequestRetentionBytes,
} from "../checks/runner/envelope.js";
import type {
  AnalyzerExecutionSession,
  AnalyzerExecutor,
} from "../checks/runner/executor.js";
import { ServiceUnavailableError } from "../platform/service-unavailable.js";
import { LIMITS } from "../settings/limits.js";
import {
  type ByteBudget,
  HEX,
  proof,
  throwFirstRejection,
  verifyProof,
} from "./protocol.js";
import {
  type ServerConnectionState,
  exchange,
} from "./server-connection-state.js";
import {
  closeSession,
  openSession,
  operateSession,
} from "./server-sessions.js";
import type { ServiceStatus } from "./server.js";
import type { ServiceState } from "./state.js";
import { ServiceConnection } from "./transport.js";

export interface SessionOwner {
  readonly sessionId: string;
  exchange(type: string, fields: object): Promise<void>;
}

export interface ServiceStopRequest {
  readonly peer: ServiceConnection;
  readonly id: number;
  readonly drain: boolean;
  exchange(type: string, fields: object): Promise<void>;
  /** Exclude only the stop that owns shutdown from its connection's cleanup. */
  accepted(): void;
}

/** Whole-service authority stays with the host; all session/job maps stay local. */
export interface ServiceConnectionHost {
  readonly state: Pick<ServiceState, "lease" | "removeLease">;
  readonly identity: string;
  readonly secret: string;
  readonly executor: Pick<AnalyzerExecutor, "openSession">;
  readonly input: ByteBudget;
  readonly output: ByteBudget;
  readonly decoded: ByteBudget;
  readonly resultOutput: ByteBudget;
  readonly stopping: boolean;
  readonly draining: boolean;
  readonly activeSessions: number;
  status(): ServiceStatus;
  operationsFull(): boolean;
  admitOperation(): void;
  releaseOperation(): void;
  reserveSession(): void;
  releaseSession(): void;
  failCleanup(): void;
  ownSession(session: AnalyzerExecutionSession, owner: SessionOwner): void;
  cleaning(peer: ServiceConnection, cleanup: Promise<void>): void;
  stop(request: ServiceStopRequest): Promise<void>;
}

function wireError(error: unknown): object {
  if (error instanceof AnalyzerCapacityError)
    return { code: error.code, scope: error.scope };
  if (error instanceof CheckIncompleteError)
    return { code: "incomplete", incomplete: incompleteErrorDetails(error) };
  if (error instanceof AnalyzerJobError)
    return { code: "analyzer", diagnostic: error.diagnostic };
  return { code: "unavailable" };
}

function authenticate(connection: ServerConnectionState, value: unknown): void {
  const { host, peer } = connection;
  if (
    connection.phase === 0 &&
    hasOnlyFields(value, ["type", "identity", "nonce"]) &&
    value.type === "hello" &&
    value.identity === host.identity &&
    typeof value.nonce === "string" &&
    HEX.test(value.nonce)
  ) {
    connection.phase = 1;
    connection.clientNonce = value.nonce;
    connection.serverNonce = randomBytes(32).toString("hex");
    void peer
      .send({
        type: "challenge",
        nonce: connection.serverNonce,
        proof: proof(host.secret, {
          role: "server",
          identity: host.identity,
          clientNonce: connection.clientNonce,
          serverNonce: connection.serverNonce,
        }),
      })
      .catch(() => peer.destroy());
  } else if (
    connection.phase === 1 &&
    hasOnlyFields(value, ["type", "proof"]) &&
    value.type === "authenticate" &&
    verifyProof(value.proof, host.secret, {
      role: "client",
      identity: host.identity,
      clientNonce: connection.clientNonce,
      serverNonce: connection.serverNonce,
    })
  ) {
    connection.phase = 2;
    clearTimeout(connection.handshake);
    peer.authenticated();
    void peer.send({ type: "authenticated" }).catch(() => peer.destroy());
  } else peer.destroy();
}

function acknowledge(
  connection: ServerConnectionState,
  value: unknown,
  release: () => void,
): boolean {
  const { peer, exchanges } = connection;
  if (!(
    hasOnlyFields(value, ["id", "op", "eventId"]) &&
    value.op === "ack" &&
    typeof value.eventId === "string" &&
    HEX.test(value.eventId) &&
    Number.isSafeInteger(value.id) &&
    (value.id as number) > connection.lastId
  ))
    return false;
  try {
    connection.lastId = value.id as number;
    const waiter = exchanges.get(value.eventId);
    if (!waiter) throw new ServiceUnavailableError();
    exchanges.delete(value.eventId);
    waiter.resolve();
    void peer
      .send({ id: value.id, ok: true, result: null })
      .catch(() => peer.destroy());
    release();
  } catch {
    release();
    peer.destroy();
  }
  return true;
}

/** Stop and drain replies are sent by the shutdown that owns them. */
function sendResult(
  connection: ServerConnectionState,
  id: number,
  op: unknown,
  result: unknown,
): Promise<void> | undefined {
  const { peer } = connection;
  return op === "stop" || op === "drain"
    ? undefined
    : peer.sendResult({ id, ok: true, result }).catch((error) => {
        if (!(error instanceof AnalyzerCapacityError)) throw error;
        return peer.send({
          id,
          ok: false,
          error: wireError(
            new CheckIncompleteError({
              code: "ANALYZER_RESULT_CAPACITY_EXCEEDED",
              message:
                "The analyzer result exceeds the background service's transfer capacity.",
              remediation:
                "Retry with --no-service, or scan a smaller set of projects.",
            }),
          ),
        });
      });
}

function dispatch(
  connection: ServerConnectionState,
  value: unknown,
  release: () => void,
): void {
  const { host, peer, inFlight } = connection;
  let releaseDecoded: (() => void) | undefined;
  let admittedId: number | undefined;
  try {
    if (
      !hasOnlyFields(value, [
        "id",
        "op",
        "sessionId",
        "request",
        "options",
        "jobId",
      ]) ||
      !Number.isSafeInteger(value.id) ||
      (value.id as number) <= connection.lastId ||
      typeof value.op !== "string"
    )
      throw new ServiceUnavailableError();
    const id = value.id as number;
    connection.lastId = id;
    admittedId = id;
    if (connection.pending >= 16 || host.operationsFull())
      throw new AnalyzerCapacityError("job");
    releaseDecoded = host.decoded.reserve(analyzerRequestRetentionBytes(value));
    connection.pending++;
    host.admitOperation();
    const operation = operate(connection, value);
    inFlight.set(id, operation);
    void operation
      .then(
        (result) => sendResult(connection, id, value.op, result),
        (error) => peer.send({ id, ok: false, error: wireError(error) }),
      )
      .catch(() => peer.destroy())
      .finally(() => {
        inFlight.delete(id);
        connection.pending--;
        host.releaseOperation();
        releaseDecoded?.();
        release();
      });
  } catch (error) {
    releaseDecoded?.();
    if (error instanceof AnalyzerCapacityError && admittedId !== undefined) {
      void peer
        .send({ id: admittedId, ok: false, error: wireError(error) })
        .catch(() => peer.destroy())
        .finally(release);
    } else {
      release();
      peer.destroy();
    }
  }
}

async function operate(
  connection: ServerConnectionState,
  value: Record<string, unknown>,
): Promise<unknown> {
  const { host, peer } = connection;
  if (host.stopping) throw new ServiceUnavailableError();
  if (value.op === "status" && hasOnlyFields(value, ["id", "op"]))
    return host.status();
  if (
    (value.op === "stop" || value.op === "drain") &&
    hasOnlyFields(value, ["id", "op"])
  ) {
    await host.stop({
      peer,
      id: value.id as number,
      drain: value.op === "drain",
      exchange: (type, fields) => exchange(connection, type, fields),
      accepted() {
        connection.stopRequestId = value.id as number;
      },
    });
    return { state: "stopped" };
  }
  if (value.op === "open" && hasOnlyFields(value, ["id", "op", "options"]))
    return await openSession(connection, value.options);
  if (
    value.op === "cancel" &&
    hasOnlyFields(value, ["id", "op", "jobId"]) &&
    Number.isSafeInteger(value.jobId)
  ) {
    connection.jobs.get(value.jobId as number)?.abort();
    return null;
  }
  return await operateSession(connection, value);
}

/** Finish every session and operation the closed connection still owns. */
async function cleanUpConnection(
  connection: ServerConnectionState,
): Promise<void> {
  const { sessions, inFlight } = connection;
  const results = await Promise.allSettled(
    [...sessions.entries()].map(([id]) => closeSession(connection, id)),
  );
  // The stop operation itself awaits server shutdown. Everything else,
  // including competing stop handoffs, must finish its own cleanup.
  await Promise.allSettled(
    [...inFlight]
      .filter(([id]) => id !== connection.stopRequestId)
      .map(([, operation]) => operation),
  );
  throwFirstRejection(results);
}

function connectionClosed(connection: ServerConnectionState): void {
  const { host, peer, jobs, exchanges } = connection;
  clearTimeout(connection.handshake);
  for (const job of jobs.values()) job.abort();
  for (const exchange of exchanges.values())
    exchange.reject(new ServiceUnavailableError());
  exchanges.clear();
  host.cleaning(peer, cleanUpConnection(connection));
}

function receive(
  connection: ServerConnectionState,
  value: unknown,
  release: () => void,
): void {
  if (connection.phase < 2) {
    authenticate(connection, value);
    release();
    return;
  }
  if (acknowledge(connection, value, release)) return;
  dispatch(connection, value, release);
}

export function acceptServiceConnection(
  socket: Socket,
  host: ServiceConnectionHost,
): ServiceConnection {
  // Deadline only for unauthenticated peers to prevent exhausting client slots.
  const handshake = setTimeout(
    () => socket.destroy(),
    LIMITS.service.handshakeMs,
  );
  const peer = new ServiceConnection(socket, {
    input: host.input,
    output: host.output,
    resultOutput: host.resultOutput,
    receive: (value, release) => receive(connection, value, release),
  });
  const connection: ServerConnectionState = {
    socket,
    host,
    peer,
    handshake,
    sessions: new Map(),
    leases: new Map(),
    exchanges: new Map(),
    inFlight: new Map(),
    jobs: new Map(),
    stopRequestId: undefined,
    phase: 0,
    clientNonce: "",
    serverNonce: "",
    lastId: 0,
    pending: 0,
    opening: 0,
  };
  socket.once("close", () => connectionClosed(connection));
  return peer;
}
