import { hasOnlyFields } from "../../../shared/is-record.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { isServiceConcurrency } from "../contract/protocol.js";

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

export function decodeStatus(value: unknown): ServiceStatus {
  if (
    !hasOnlyFields(value, [
      "state",
      "pid",
      "activeSessions",
      "concurrency",
      "draining",
    ]) ||
    value.state !== "running" ||
    (value.draining !== undefined && value.draining !== true) ||
    !Number.isSafeInteger(value.pid) ||
    (value.pid as number) <= 0 ||
    !Number.isSafeInteger(value.activeSessions) ||
    (value.activeSessions as number) < 0 ||
    (value.activeSessions as number) > 32 ||
    !isServiceConcurrency(value.concurrency)
  )
    throw new ServiceUnavailableError();
  return value as unknown as ServiceStatus;
}

export function expectStopped(result: unknown): void {
  if (!hasOnlyFields(result, ["state"]) || result.state !== "stopped")
    throw new ServiceUnavailableError();
}
