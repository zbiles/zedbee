import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TelemetryEvent } from "../../../../src/features/telemetry/contract/schema.js";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { startTelemetry } from "../../../../src/features/telemetry/domain/client.js";

const roots: string[] = [];

afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "telemetry-consent-"));
  roots.push(root);
  return new TelemetryStore(join(root, "state"));
}

function startInCi(store: TelemetryStore) {
  const sent: TelemetryEvent["event"][] = [];
  const client = startTelemetry({
    command: "scan",
    env: { CI: "1" },
    store,
    send: async (events) => {
      await Promise.resolve();
      sent.push(...events.map(({ event }) => event));
      return true;
    },
  });
  return { client, sent };
}

describe("turning telemetry off while a command runs", () => {
  it("stops a CI command from reporting its end", async () => {
    const store = fixture();
    const { client, sent } = startInCi(store);
    await vi.waitFor(() => expect(sent).toEqual(["scan_started"]));

    store.setEnabled(false);
    client.finish(0);
    await client.flush(false);

    expect(sent).toEqual(["scan_started"]);
  });

  it("drops CI events that were waiting to be sent", async () => {
    const store = fixture();
    const { client, sent } = startInCi(store);
    client.finish(0);
    store.setEnabled(false);
    await client.flush(false);

    expect(sent).toEqual([]);
  });

  it("sends nothing when the saved choice can no longer be read", async () => {
    const store = fixture();
    store.setEnabled(true);
    const { client, sent } = startInCi(store);
    writeFileSync(join(store.directory, "state-v2.json"), "{");
    client.finish(0);
    await client.flush(false);

    expect(sent).toEqual([]);
  });

  it("neither saves an event nor starts the sender on a person's machine", () => {
    const store = fixture();
    const launch = vi.fn();
    const client = startTelemetry({ command: "scan", env: {}, store, launch });
    expect(launch).toHaveBeenCalledTimes(1);

    store.setEnabled(false);
    client.finish(0);

    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.read()?.events).toEqual([]);
  });
});

it("starts nothing for a person who turned telemetry off earlier", () => {
  const store = fixture();
  store.setEnabled(false);
  const launch = vi.fn();
  const client = startTelemetry({ command: "scan", env: {}, store, launch });
  client.finish(0);

  expect(launch).not.toHaveBeenCalled();
  expect(store.read()).toMatchObject({ enabled: false, events: [] });
});
