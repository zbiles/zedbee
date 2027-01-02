import { analyzerWorkerCount } from "#src/features/check-workers/index.js";
import { ServiceUnavailableError } from "#src/core/platform/service-unavailable.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { ServiceClient } from "../data/client-connection.js";
import { startCandidate } from "../data/client-startup.js";
import { assertEndpointFits } from "../data/transport.js";
import { connectService } from "../data/connect-service.js";
import {
  type ServiceIdentity,
  serviceIdentity,
  serviceLocation,
} from "../data/identity.js";
import { ServiceState } from "../data/state.js";
import { decodeStatus, expectStopped } from "./status-reply.js";

/** Retire a service left by another installation, once its sessions finish. */
async function drainStaleService(stale: ServiceClient): Promise<void> {
  let result: unknown;
  try {
    result = await stale.request("drain");
  } catch {
    // A competing drain may close this connection before its reply. A live
    // service that still answers status instead needs explicit recovery;
    // legacy stop would cancel a session admitted after a status check.
    let running = false;
    try {
      decodeStatus(await stale.request("status"));
      running = true;
    } catch {}
    if (!running) return;
    const error = new ServiceUnavailableError();
    error.message =
      "The previous analyzer service could not drain safely. After active scans finish, run `zedbee service stop` and retry.";
    throw error;
  }
  expectStopped(result);
}

/** Finds, replaces or starts the one service that matches this installation. */
class ServiceAcquisition {
  constructor(
    private readonly state: ServiceState,
    private readonly identity: ServiceIdentity,
    private readonly concurrency: 1 | 2 | 4,
    /** True once a service that can still publish discovery has started. */
    private started: boolean,
  ) {}

  async connect(): Promise<ServiceClient> {
    let client = await this.connectCurrent();
    const start = performance.now();
    while (!client && performance.now() - start < LIMITS.service.startupMs) {
      if (!this.started) await this.startWhenFree();
      client = await this.connectCurrent();
      if (!client)
        await new Promise((resolve) =>
          setTimeout(resolve, LIMITS.service.pollMs),
        );
    }
    if (!client) throw new ServiceUnavailableError();
    return client;
  }

  private async connectCurrent(): Promise<ServiceClient | undefined> {
    const record = await this.state.read();
    if (!record) return undefined;
    let connected: ServiceClient;
    try {
      connected = await connectService(this.state, record);
    } catch {
      return undefined;
    }
    if (record.identity === this.identity.content) return connected;
    // An early candidate may have reported busy while this stale owner was
    // publishing discovery. Retiring it permits one fresh startup attempt.
    this.started = false;
    // Authenticate the exact stale record. Rereading through stopService could
    // target a replacement published by another upgrader in the meantime.
    try {
      await drainStaleService(connected);
      return undefined;
    } finally {
      // The provisional reply/socket loss is not cleanup proof. This awaits
      // the handed-off lease, released after endpoint and owner-lock cleanup.
      await connected.close();
    }
  }

  // A competing upgrader can lose its drain socket while the old owner is
  // still cleaning up. Wait for ownership availability or matching discovery
  // before starting; a premature busy candidate cannot replace that owner.
  private async startWhenFree(): Promise<void> {
    const release = await this.state.lock();
    if (!release) return;
    await release();
    this.started =
      (await startCandidate(
        this.identity,
        Promise.resolve(this.identity),
        this.concurrency,
      )) === "ready";
  }
}

export async function acquireServiceClient(options: {
  readonly concurrency?: 1 | 2 | 4;
  readonly directory?: string;
}): Promise<ServiceClient> {
  const location = await serviceLocation(options.directory);
  const state = new ServiceState(location.directory);
  assertEndpointFits(state);
  await state.prepare();
  const record = await state.read();
  const pendingIdentity = serviceIdentity(options.directory);
  const concurrency = options.concurrency ?? analyzerWorkerCount();
  // Discovery absence allows the two independent descriptions to overlap. Existing
  // discovery still requires the caller's complete identity before connecting.
  const candidate = record
    ? undefined
    : startCandidate(location, pendingIdentity, concurrency);
  void candidate?.catch(() => {});
  let identity: ServiceIdentity;
  try {
    identity = await pendingIdentity;
  } catch (error) {
    await candidate?.catch(() => {});
    throw error;
  }
  // Busy means ownership is still held, not that a usable service started.
  const started = (await candidate) === "ready";
  return new ServiceAcquisition(
    state,
    identity,
    concurrency,
    started,
  ).connect();
}
