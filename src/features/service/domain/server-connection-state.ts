import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import type { AnalyzerExecutionSession } from "../../../checks/runner/executor-types.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import type { ServiceConnectionHost } from "./server-connection-host.js";
import type { StateLease } from "./state.js";
import type { ServiceConnection } from "./transport.js";

/** Everything one accepted connection tracks, from handshake to cleanup. */
export interface ServerConnectionState {
  readonly socket: Socket;
  readonly host: ServiceConnectionHost;
  readonly peer: ServiceConnection;
  /** Deadline for the peer to authenticate. */
  readonly handshake: NodeJS.Timeout;
  readonly sessions: Map<string, AnalyzerExecutionSession>;
  readonly leases: Map<string, StateLease>;
  readonly exchanges: Map<
    string,
    { resolve(): void; reject(error: Error): void }
  >;
  readonly inFlight: Map<number, Promise<unknown>>;
  readonly jobs: Map<number, AbortController>;
  stopRequestId: number | undefined;
  /** 0 awaits hello, 1 awaits the client's proof, 2 is authenticated. */
  phase: number;
  clientNonce: string;
  serverNonce: string;
  lastId: number;
  pending: number;
  opening: number;
}

export async function exchange(
  connection: ServerConnectionState,
  type: string,
  fields: object,
): Promise<void> {
  const { socket, host, peer, exchanges } = connection;
  if (socket.destroyed || host.stopping || exchanges.size >= 8)
    throw new ServiceUnavailableError();
  const eventId = randomBytes(32).toString("hex");
  const acknowledged = new Promise<void>((resolve, reject) =>
    exchanges.set(eventId, { resolve, reject }),
  );
  try {
    await peer.send({ type, eventId, ...fields });
    await acknowledged;
  } catch (error) {
    exchanges.get(eventId)?.reject(new ServiceUnavailableError());
    await acknowledged.catch(() => {});
    throw error;
  } finally {
    exchanges.delete(eventId);
  }
}
