import type { AnalyzerExecutor } from "../../check-workers/index.js";
import { hasOnlyFields } from "../../../shared/is-record.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { acquireServiceClient } from "./acquire-client.js";
import type { ServiceClient } from "../data/client-connection.js";
import { executorForConnection } from "./client-executor.js";
import { connectService } from "../data/connect-service.js";
import { serviceLocation } from "../data/identity.js";
import { isServiceConcurrency } from "../contract/protocol.js";
import { ServiceState, type StateLease } from "../data/state.js";
import {
  type ServiceStatus,
  decodeStatus,
  expectStopped,
} from "./status-reply.js";

interface ServiceOptions {
  readonly concurrency?: 1 | 2 | 4;
  /** Internal embedding/test isolation; never taken from repository configuration. */
  readonly directory?: string;
}

function validateOptions(options: ServiceOptions): void {
  const concurrency = options.concurrency;
  if (
    !hasOnlyFields(options, ["directory", "concurrency"]) ||
    !isServiceConcurrency(concurrency ?? 2) ||
    (options.directory !== undefined && typeof options.directory !== "string")
  )
    throw new ServiceUnavailableError();
}

export async function acquireServiceExecutor(
  options: ServiceOptions = {},
): Promise<AnalyzerExecutor> {
  validateOptions(options);
  const client = await acquireServiceClient(options);
  try {
    const status = decodeStatus(await client.request("status"));
    if (
      status.state !== "running" ||
      status.draining === true ||
      (options.concurrency !== undefined &&
        status.concurrency !== options.concurrency)
    )
      throw new ServiceUnavailableError();
    return executorForConnection(client);
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function manage(
  op: "status" | "stop",
  options: ServiceOptions,
): Promise<ServiceStatus> {
  let client: ServiceClient | undefined;
  try {
    validateOptions(options);
    const location = await serviceLocation(options.directory),
      state = new ServiceState(location.directory);
    const record = await state.read();
    if (!record) {
      if (op === "stop") {
        // Discovery can disappear before shutdown releases startup ownership.
        // Inspect only an existing lock: management must never create state.
        let lease: StateLease | undefined;
        try {
          lease = await state.lease(undefined, false);
          if (!lease.acquire()) return { state: "unavailable" };
        } catch (error) {
          if (!isFileNotFound(error)) throw error;
        } finally {
          await lease?.close();
        }
      }
      return { state: "stopped" };
    }
    client = await connectService(state, record);
    const result = await client.request(op);
    if (op === "stop") {
      expectStopped(result);
      return { state: "stopped" };
    }
    return decodeStatus(result);
  } catch {
    return { state: "unavailable" };
  } finally {
    await client?.close();
  }
}

export function serviceStatus(
  options: ServiceOptions = {},
): Promise<ServiceStatus> {
  return manage("status", options);
}

export function stopService(
  options: ServiceOptions = {},
): Promise<ServiceStatus> {
  return manage("stop", options);
}
