import { LIMITS } from "../../../shared/settings/limits.js";

/** True while an event timestamp is still inside the retention window. */
export function withinTelemetryRetention(timestamp: string): boolean {
  return Date.parse(timestamp) >= Date.now() - LIMITS.telemetry.retentionMs;
}
