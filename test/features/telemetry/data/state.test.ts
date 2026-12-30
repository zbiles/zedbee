import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { telemetryEventSchema } from "../../../../src/features/telemetry/contract/schema.js";
import { randomUUID } from "node:crypto";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const roots = removedAfterEach();

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "telemetry-state-"));
  roots.push(root);
  return { root, store: new TelemetryStore(join(root, "state")) };
}

function sample() {
  return telemetryEventSchema.parse({
    schema_version: 1,
    event: "scan_started",
    event_id: randomUUID(),
    run_id: randomUUID(),
    timestamp: new Date().toISOString(),
    version: "0.1.0",
    os: "linux",
    arch: "x64",
    node_major: 24,
    command: "scan",
    environment: "ci_not_detected",
    invocation_source: "unspecified",
    installation_id: randomUUID(),
    scan_mode: "staged",
  });
}

describe("private telemetry state", () => {
  it("status is read-only; identity and opt-out survive another store instance", () => {
    const { root, store } = fixture();
    expect(store.read()).toBeUndefined();
    expect(existsSync(join(root, "state"))).toBe(false);
    const initial = store.initialize();
    expect(initial.enabled).toBe(true);
    store.enqueue(sample());
    store.setEnabled(false);
    const reopened = new TelemetryStore(join(root, "state"));
    expect(reopened.read()).toMatchObject({
      enabled: false,
      installation_id: initial.installation_id,
      events: [],
    });
    reopened.enqueue(sample());
    expect(reopened.read()?.events).toEqual([]);
  });
  it("keeps the installation identity stable when initialized again", () => {
    const { store } = fixture();
    const first = store.initialize();
    expect(store.initialize().installation_id).toBe(first.installation_id);
  });
  it("bounds the outbox and acknowledges only delivered IDs", () => {
    const { store } = fixture();
    store.initialize();
    for (let i = 0; i < 104; i++) store.enqueue(sample());
    const events = store.pending();
    expect(events).toHaveLength(100);
    const later = sample();
    store.enqueue(later);
    store.acknowledge(events.slice(0, 20).map((e) => e.event_id));
    expect(store.pending().some((e) => e.event_id === later.event_id)).toBe(
      true,
    );
    expect(
      store.pending().some((e) => e.event_id === events[19]!.event_id),
    ).toBe(false);
  });
  it("rejects corrupt preferences and symlinked state without overwriting targets", () => {
    const { root, store } = fixture();
    store.initialize();
    const path = join(root, "state", "state.json");
    writeFileSync(path, "broken");
    expect(() => store.initialize()).toThrow();
    expect(readFileSync(path, "utf8")).toBe("broken");
    rmSync(path);
    const target = join(root, "target");
    writeFileSync(target, "private");
    symlinkSync(target, path);
    expect(() => store.setEnabled(false)).toThrow();
    expect(readFileSync(target, "utf8")).toBe("private");
  });
});
