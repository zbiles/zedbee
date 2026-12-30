import { randomBytes } from "node:crypto";
import type { Server } from "node:net";
import { performance } from "node:perf_hooks";
import {
  type AnalyzerExecutionSession,
  type AnalyzerExecutor,
  createLocalAnalyzerExecutor,
} from "../checks/runner/executor.js";
import { ServiceUnavailableError } from "../platform/service-unavailable.js";
import { LIMITS } from "../settings/limits.js";
import { ByteBudget } from "./protocol.js";
import {
  type ServiceConnectionHost,
  type ServiceStopRequest,
  type SessionOwner,
  acceptServiceConnection,
} from "./server-connection.js";
import {
  type ServiceState,
  type StateLease,
  removeLeaseUnlessDeferred,
} from "./state.js";
import { type ServiceConnection, listenPrivate } from "./transport.js";

export type ServiceStatus =
  | { readonly state: "stopped" }
  | { readonly state: "unavailable" }
  | {
      readonly state: "running";
      readonly pid: number;
      readonly activeSessions: number;
      readonly draining?: true;
      readonly concurrency: 1 | 2 | 4;
    };

export class IdleLifetime {
  active = 0;
  private idleSince: number;
  constructor(private readonly clock: () => number = () => performance.now()) {
    this.idleSince = clock();
  }
  get expired(): boolean {
    return this.active === 0 && this.clock() - this.idleSince >= 300000;
  }
  open(): void {
    this.active++;
  }
  close(): void {
    if (--this.active === 0) this.idleSince = this.clock();
  }
}

/** The stop request that triggered shutdown, and its cleanup witness. */
interface StopOwner {
  readonly request: ServiceStopRequest;
  readonly completion: StateLease;
}

/** Whole-service state: admission, byte budgets and the one shared shutdown. */
class ServiceServer implements ServiceConnectionHost {
  readonly instance = randomBytes(32).toString("hex");
  readonly secret = randomBytes(32).toString("hex");
  readonly input = new ByteBudget(LIMITS.service.bufferedBytes);
  readonly decoded = new ByteBudget(LIMITS.service.bufferedBytes);
  readonly output = new ByteBudget(LIMITS.service.bufferedBytes);
  readonly resultOutput = new ByteBudget(LIMITS.service.retainedResultBytes);
  readonly executor: AnalyzerExecutor;
  stopping = false;
  private readonly owners = new WeakMap<
    AnalyzerExecutionSession,
    SessionOwner
  >();
  private readonly idle = new IdleLifetime();
  private readonly clients = new Set<ServiceConnection>();
  private readonly cleanups = new Set<Promise<void>>();
  private listener!: Server;
  private idleTimer: NodeJS.Timeout | undefined;
  private drainRequests = 0;
  private operations = 0;
  private cleanupFailed = false;
  private closing: Promise<void> | undefined;

  constructor(
    readonly state: ServiceState,
    readonly identity: string,
    private readonly concurrency: 1 | 2 | 4,
    private readonly releaseOwnership: () => Promise<void>,
  ) {
    this.executor = createLocalAnalyzerExecutor({
      concurrency,
      ownership: {
        acquire: (session, witness) => {
          const { sessionId, exchange } = this.ownerOf(session);
          return exchange("tree-acquire", { sessionId, witness });
        },
        release: (session, witness) => {
          const { sessionId, exchange } = this.ownerOf(session);
          return exchange("tree-release", { sessionId, witnessId: witness.id });
        },
      },
    });
  }

  get draining(): boolean {
    return this.drainRequests !== 0;
  }

  get activeSessions(): number {
    return this.idle.active;
  }

  async listen(): Promise<void> {
    this.listener = await listenPrivate(this.state, this.instance, (socket) => {
      if (this.stopping || this.clients.size >= 16) {
        socket.destroy();
        return;
      }
      this.clients.add(acceptServiceConnection(socket, this));
    });
    // Time is measured from the last completed release; requests/status cannot
    // extend an idle lifetime. This never imposes a deadline on an analyzer.
    this.idleTimer = setInterval(() => {
      if (this.idle.expired) void this.close().catch(() => {});
    }, 1000);
    const { identity, instance, secret } = this;
    try {
      await this.state.publish({ version: 1, identity, instance, secret });
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  status(): ServiceStatus {
    return {
      state: "running",
      pid: process.pid,
      activeSessions: this.idle.active,
      ...(this.draining || this.stopping ? { draining: true as const } : {}),
      concurrency: this.concurrency,
    };
  }

  operationsFull(): boolean {
    return this.operations >= 128;
  }

  admitOperation(): void {
    this.operations++;
  }

  releaseOperation(): void {
    this.operations--;
  }

  reserveSession(): void {
    this.idle.open();
  }

  releaseSession(): void {
    this.idle.close();
  }

  ownSession(session: AnalyzerExecutionSession, owner: SessionOwner): void {
    this.owners.set(session, owner);
  }

  failCleanup(): void {
    this.cleanupFailed = true;
    // Preserve failed cleanup as a rejected shutdown, without an unhandled rejection.
    void this.close().catch(() => {});
  }

  cleaning(peer: ServiceConnection, cleanup: Promise<void>): void {
    this.cleanups.add(cleanup);
    void cleanup
      .catch(() => this.failCleanup())
      .finally(() => {
        this.cleanups.delete(cleanup);
        this.clients.delete(peer);
      });
  }

  async stop(request: ServiceStopRequest): Promise<void> {
    // Drain admission changes synchronously before an already admitted open
    // can yield. Those sessions retain their ownership until they close.
    if (request.drain) this.drainRequests++;
    const id = randomBytes(32).toString("hex");
    let lease: StateLease | undefined;
    let retained = false;
    try {
      lease = await this.state.lease(id);
      if (!lease.acquire()) throw new ServiceUnavailableError();
      // Hand off the source-free cleanup witness before the provisional reply.
      await request.exchange("io-acquire", { sessionId: id });
      if (request.drain) await this.sessionsDrained(request.peer);
      if (request.peer.socket.destroyed || this.stopping)
        throw new ServiceUnavailableError();
      retained = true;
      request.accepted();
      await this.close({ request, completion: lease });
    } finally {
      if (request.drain) this.drainRequests--;
      if (!retained && lease !== undefined) {
        await lease.close();
        await removeLeaseUnlessDeferred(this.state, id);
      }
    }
  }

  /** Every caller shares one shutdown; only the first may own its reply. */
  close(stop?: StopOwner): Promise<void> {
    if (!this.closing) {
      this.stopping = true;
      clearInterval(this.idleTimer);
      this.closing = this.shutDown(stop);
    }
    return this.closing;
  }

  private ownerOf(session: AnalyzerExecutionSession): SessionOwner {
    const owner = this.owners.get(session);
    if (!owner) throw new ServiceUnavailableError();
    return owner;
  }

  private async sessionsDrained(peer: ServiceConnection): Promise<void> {
    while (this.idle.active > 0 && !peer.socket.destroyed && !this.stopping)
      await new Promise((resolve) =>
        setTimeout(resolve, LIMITS.service.pollMs),
      );
  }

  private async shutDown(stop: StopOwner | undefined): Promise<void> {
    const listenerClosed = new Promise<void>((resolve, reject) =>
      this.listener.close((error) => (error ? reject(error) : resolve())),
    );
    await this.executor.close();
    const preserved = stop?.request.peer;
    for (const client of this.clients)
      if (client !== preserved) client.destroy();
    await Promise.all([...this.cleanups]);
    await this.state.clear(this.instance);
    if (stop) await this.replyStopped(stop.request);
    await listenerClosed;
    // Socket close handlers start asynchronously after destroy(). Now all
    // have run: drain their state I/O before releasing either final witness.
    await Promise.all([...this.cleanups]);
    if (this.cleanupFailed) throw new ServiceUnavailableError();
    await this.releaseOwnership();
    // Never release this witness in finally: failed endpoint/startup
    // cleanup must retain it until OS process death supplies the proof.
    // This is the final server-owned state operation. The authenticated
    // client alone removes this unique completion file; client death may
    // leave an inert zero-byte file, never a live ownership claim.
    await stop?.completion.close();
  }

  private async replyStopped({ peer, id }: ServiceStopRequest): Promise<void> {
    await peer.send({ id, ok: true, result: { state: "stopped" } });
    peer.socket.end();
    peer.socket.once("finish", () => peer.destroy());
  }
}

export async function startServiceServer(
  state: ServiceState,
  identity: string,
  concurrency: 1 | 2 | 4,
  releaseOwnership: () => Promise<void>,
) {
  const server = new ServiceServer(
    state,
    identity,
    concurrency,
    releaseOwnership,
  );
  await server.listen();
  return {
    status: () => server.status(),
    close: () => server.close(),
    instance: server.instance,
  };
}
