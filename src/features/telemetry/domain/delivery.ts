import { LIMITS } from "../../../shared/settings/limits.js";
import {
  enrichTelemetryEvent,
  TelemetryDetailsStore,
} from "../data/details-store.js";
import type {
  ScanDetails,
  ScanPerformanceTelemetry,
  TelemetryV1Event,
} from "../contract/schema.js";
import type { TelemetryStore } from "../data/state.js";
import type { TelemetrySend } from "./transport.js";

/** An event, with the optional detail a finished scan adds to it. */
interface OutgoingEvent {
  readonly event: TelemetryV1Event;
  readonly scanDetails?: ScanDetails | undefined;
  readonly performance?: ScanPerformanceTelemetry | undefined;
}

export interface TelemetryDelivery {
  deliver(outgoing: OutgoingEvent): void;
  flush(cancelled: boolean, signal?: AbortSignal): Promise<void>;
}

function enriched({ event, scanDetails, performance }: OutgoingEvent) {
  return enrichTelemetryEvent(
    event,
    scanDetails
      ? { ...scanDetails, ...(performance ? { performance } : {}) }
      : undefined,
  );
}

/** Keeps events on this machine for a background sender. */
export class QueuedDelivery implements TelemetryDelivery {
  readonly #details: TelemetryDetailsStore;

  constructor(
    private readonly store: TelemetryStore,
    private readonly launch: () => void,
  ) {
    this.#details = new TelemetryDetailsStore(store.directory);
  }

  deliver(outgoing: OutgoingEvent): void {
    const { event, scanDetails, performance } = outgoing;
    if (enriched(outgoing).schema_version >= 2 && scanDetails) {
      try {
        this.#details.write(event, scanDetails, performance);
      } catch {}
    }
    this.store.enqueue(event);
    this.launch();
  }

  async flush(): Promise<void> {}
}

/** Sends from this process, in order: CI machines keep nothing for later. */
export class DirectDelivery implements TelemetryDelivery {
  readonly #controller = new AbortController();
  #pending = Promise.resolve();

  constructor(
    private readonly send: TelemetrySend,
    private readonly allowed: () => boolean,
  ) {}

  deliver(outgoing: OutgoingEvent): void {
    const wire = enriched(outgoing);
    const { signal } = this.#controller;
    this.#pending = this.#pending
      .then(async () => {
        if (!signal.aborted && this.allowed()) await this.send([wire], signal);
      })
      .catch(() => {});
  }

  async flush(cancelled: boolean, signal?: AbortSignal): Promise<void> {
    if (cancelled || signal?.aborted) {
      this.#controller.abort();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        this.#pending,
        new Promise<void>((resolve) => {
          onAbort = () => {
            this.#controller.abort();
            resolve();
          };
          signal?.addEventListener("abort", onAbort, { once: true });
        }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, LIMITS.telemetry.flushMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      this.#controller.abort();
    }
  }
}
