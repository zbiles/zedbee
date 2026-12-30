import type { AnalyzerExecutionSession } from "../../../checks/runner/executor-types.js";
import { hasOnlyFields } from "../../../shared/is-record.js";
import { randomBytes } from "node:crypto";
import { AnalyzerCapacityError } from "../../../checks/runner/envelope.js";
import type { AnalyzerRequest } from "../../../checks/runner/protocol.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import {
  exchange,
  type ServerConnectionState,
} from "./server-connection-state.js";
import { removeLeaseUnlessDeferred, type StateLease } from "./state.js";

export async function closeSession(
  connection: ServerConnectionState,
  id: string,
): Promise<void> {
  const { host, sessions, leases } = connection;
  const session = sessions.get(id);
  if (!session) throw new ServiceUnavailableError();
  // Concurrent close/disconnect callers share the session's shutdown. Only
  // the caller that removes the reservation may hand the lease back.
  try {
    await session.close();
  } catch (error) {
    host.failCleanup();
    throw error;
  } finally {
    if (sessions.delete(id)) {
      const lease = leases.get(id);
      leases.delete(id);
      await releaseReservation(connection, id, lease);
    }
  }
}

async function releaseReservation(
  connection: ServerConnectionState,
  id: string,
  lease?: StateLease,
): Promise<void> {
  const { socket, host } = connection;
  try {
    await lease?.close();
  } catch (error) {
    host.failCleanup();
    throw error;
  } finally {
    host.releaseSession();
  }
  if (!lease) return;
  if (!socket.destroyed && !host.stopping)
    await exchange(connection, "io-release", { sessionId: id });
  else await removeLeaseUnlessDeferred(host.state, id);
}

export async function openSession(
  connection: ServerConnectionState,
  options: unknown,
): Promise<{ sessionId: string }> {
  const { socket, host, sessions, leases } = connection;
  if (host.draining) throw new ServiceUnavailableError();
  if (sessions.size + connection.opening >= 4 || host.activeSessions >= 32)
    throw new AnalyzerCapacityError("session");
  if (!hasOnlyFields(options, ["sourceSelections"]))
    throw new ServiceUnavailableError();
  connection.opening++;
  host.reserveSession();
  let retained = false;
  const sessionId = randomBytes(32).toString("hex");
  let lease: StateLease | undefined;
  try {
    lease = await host.state.lease(sessionId);
    if (!lease.acquire()) throw new ServiceUnavailableError();
    await exchange(connection, "io-acquire", { sessionId });
    if (socket.destroyed || host.stopping) throw new ServiceUnavailableError();
    const session = await host.executor.openSession(options);
    if (socket.destroyed || host.stopping) {
      await session.close();
      throw new ServiceUnavailableError();
    }
    host.ownSession(session, {
      sessionId,
      exchange: (type, fields) => exchange(connection, type, fields),
    });
    sessions.set(sessionId, session);
    leases.set(sessionId, lease);
    retained = true;
    return { sessionId };
  } finally {
    connection.opening--;
    if (!retained) {
      await releaseReservation(connection, sessionId, lease);
    }
  }
}

export async function operateSession(
  connection: ServerConnectionState,
  value: Record<string, unknown>,
): Promise<unknown> {
  if (typeof value.sessionId !== "string") throw new ServiceUnavailableError();
  const session = connection.sessions.get(value.sessionId);
  if (!session) throw new ServiceUnavailableError();
  if (value.op === "close" && hasOnlyFields(value, ["id", "op", "sessionId"])) {
    await closeSession(connection, value.sessionId);
    return null;
  }
  if (
    (value.op === "run" || value.op === "run-measured") &&
    hasOnlyFields(value, ["id", "op", "sessionId", "request"])
  )
    return await runJob(connection, value, session);
  throw new ServiceUnavailableError();
}

async function runJob(
  connection: ServerConnectionState,
  value: Record<string, unknown>,
  session: AnalyzerExecutionSession,
): Promise<unknown> {
  const { jobs } = connection;
  if (jobs.size >= 8) throw new AnalyzerCapacityError("job");
  const id = value.id as number,
    controller = new AbortController();
  jobs.set(id, controller);
  try {
    const timings: {
      kind: "queue" | "worker" | "result";
      durationMs: number;
    }[] = [];
    const result = await session.run(value.request as AnalyzerRequest, {
      signal: controller.signal,
      ...(value.op === "run-measured"
        ? {
            onTiming: (
              kind: "queue" | "worker" | "result",
              durationMs: number,
            ) => {
              timings.push({ kind, durationMs });
            },
          }
        : {}),
    });
    return value.op === "run-measured" ? { result, timings } : result;
  } finally {
    jobs.delete(id);
  }
}
