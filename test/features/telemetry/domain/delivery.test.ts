import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  telemetryV1EventSchema,
  type TelemetryEvent,
} from "../../../../src/features/telemetry/contract/schema.js";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { telemetryBatches } from "../../../../src/features/telemetry/domain/batch.js";
import { startTelemetry } from "../../../../src/features/telemetry/domain/client.js";
import { DirectDelivery } from "../../../../src/features/telemetry/domain/delivery.js";
import { LIMITS } from "../../../../src/shared/settings/limits.js";

const roots: string[] = [];

afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);

function event(name: "scan_started" | "scan_finished" = "scan_started") {
  return telemetryV1EventSchema.parse({
    schema_version: 1,
    event: name,
    event_id: randomUUID(),
    run_id: randomUUID(),
    timestamp: new Date().toISOString(),
    version: "0.1.0",
    os: "linux",
    arch: "x64",
    node_major: 24,
    command: "scan",
    environment: "ci",
    ci_provider: "generic",
    invocation_source: "unspecified",
    ci_execution_id: randomUUID(),
    scan_mode: "staged",
    ...(name === "scan_finished" ? { outcome: "pass", duration_ms: 1 } : {}),
  });
}

/** A request that only ends when it is aborted. */
function stalledDelivery() {
  const sent: TelemetryEvent["event"][] = [];
  const signals: AbortSignal[] = [];
  const delivery = new DirectDelivery(
    (events, signal) => {
      sent.push(...events.map((item) => item.event));
      signals.push(signal);
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(false)),
      );
    },
    () => true,
  );
  delivery.deliver({ event: event() });
  delivery.deliver({ event: event("scan_finished") });
  return { delivery, sent, signals };
}

describe("sending from CI", () => {
  it("stops at once when the command was cancelled", async () => {
    const { delivery, sent, signals } = stalledDelivery();
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const started = performance.now();
    await delivery.flush(true);

    expect(signals[0]!.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(
      LIMITS.telemetry.flushMs / 2,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual(["scan_started"]);
  });

  it("stops at once when cancellation came before the wait", async () => {
    const { delivery, signals } = stalledDelivery();
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const started = performance.now();
    await delivery.flush(false, AbortSignal.abort());

    expect(signals[0]!.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(
      LIMITS.telemetry.flushMs / 2,
    );
  });
});

it("still saves the finished scan when its details cannot be written", () => {
  const root = mkdtempSync(join(tmpdir(), "telemetry-delivery-"));
  roots.push(root);
  const store = new TelemetryStore(join(root, "state"));
  store.initialize();
  writeFileSync(join(store.directory, "details-v2"), "", { mode: 0o600 });
  const launch = vi.fn();
  const client = startTelemetry({ command: "scan", env: {}, store, launch });
  client.scanReport?.({
    checks: [],
    summary: {
      passed: 0,
      failed: 0,
      incomplete: 0,
      warnings: 0,
      findings: [],
    },
  });
  client.finish(0);

  expect(store.pending().map((item) => item.event)).toEqual([
    "scan_started",
    "scan_finished",
  ]);
  expect(launch).toHaveBeenCalledTimes(2);
});

it("measures a command from the start it was given", () => {
  const root = mkdtempSync(join(tmpdir(), "telemetry-delivery-"));
  roots.push(root);
  const store = new TelemetryStore(join(root, "state"));
  const client = startTelemetry({
    command: "init",
    startedAt: performance.now() - 60_000,
    env: {},
    store,
    launch: () => {},
  });
  client.finish(0);

  expect(store.pending()[0]!.duration_ms).toBeGreaterThanOrEqual(60_000);
});

describe("splitting events into requests", () => {
  const size = (events: readonly TelemetryEvent[]) =>
    Buffer.byteLength(JSON.stringify({ events }));

  it("sends at most twenty events at a time, in order", () => {
    const events = Array.from({ length: 45 }, () => event());
    const batches = telemetryBatches(events);

    expect(batches.map((batch) => batch.length)).toEqual([20, 20, 5]);
    expect(batches.flat()).toEqual(events);
  });

  it("fills each request up to the size limit without passing it", () => {
    const wide = (bytes: number) => {
      const base = { ...event(), padding: "" };
      const missing = bytes - Buffer.byteLength(JSON.stringify(base));
      return { ...base, padding: "x".repeat(missing) };
    };
    const limit = LIMITS.telemetry.requestBytes;
    const empty = size([]);
    const half = (limit - empty - 1) / 2;
    const exact = [wide(Math.floor(half)), wide(Math.ceil(half))];
    expect(size(exact)).toBe(limit);

    expect(telemetryBatches([...exact, ...exact])).toEqual([exact, exact]);
    const over = [exact[0]!, wide(Math.ceil(half) + 1)];
    expect(telemetryBatches(over)).toEqual([[over[0]], [over[1]]]);
    expect(telemetryBatches([wide(limit - empty)])).toHaveLength(1);
    expect(() => telemetryBatches([wide(limit - empty + 1)])).toThrow(
      "exceeds request budget",
    );
  });
});
