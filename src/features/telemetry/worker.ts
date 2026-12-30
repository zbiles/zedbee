import { LIMITS } from "../../shared/settings/limits.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Environment } from "../../shared/settings/environment.js";
import { UserDirectories } from "../../shared/settings/directories.js";
import { TelemetryStore } from "./domain/state.js";
import { sendTelemetry, type TelemetrySend } from "./domain/transport.js";
import {
  TelemetryDetailsStore,
  enrichTelemetryEvent,
} from "./domain/details-store.js";
import { telemetryBatches } from "./domain/batch.js";
export async function drainTelemetry(
  store: TelemetryStore,
  signal: AbortSignal,
  send: TelemetrySend = sendTelemetry,
): Promise<void> {
  let release: (() => void) | undefined;
  try {
    if (
      Environment.current.telemetryDisabled ||
      Environment.current.ciProvider !== undefined
    )
      return;
    release = store.lock("sender.lock");
    const details = new TelemetryDetailsStore(store.directory);
    for (let attempt = 0; attempt < 5 && !signal.aborted; attempt++) {
      if (Environment.current.telemetryDisabled) return;
      const pending = store.pending();
      details.prune(pending.map((event) => event.event_id));
      const events =
        telemetryBatches(
          pending
            .slice(0, 20)
            .map((event) => enrichTelemetryEvent(event, details.read(event))),
        )[0] ?? [];
      if (events.length === 0) return;
      if (!(await send(events, signal))) return;
      store.acknowledge(events.map((event) => event.event_id));
      details.remove(events.map((event) => event.event_id));
    }
  } catch {
    /* Busy, unreadable, disabled, or offline: leave bounded events for later. */
  } finally {
    release?.();
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const controller = new AbortController();
  const deadline = setTimeout(() => {
    controller.abort();
    process.exit(0);
  }, LIMITS.telemetry.workerMs);
  try {
    await drainTelemetry(
      new TelemetryStore(new UserDirectories().telemetry),
      controller.signal,
    );
  } finally {
    clearTimeout(deadline);
  }
}
