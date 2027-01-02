import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { TelemetryDetailsStore } from "../../../../src/features/telemetry/data/details-store.js";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { startTelemetry } from "../../../../src/features/telemetry/domain/client.js";
import { drainTelemetry } from "../../../../src/features/telemetry/worker.js";
import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const roots = removedAfterEach();

beforeEach(() => {
  for (const name of [
    "ZEDBEE_TELEMETRY_DISABLED",
    "DO_NOT_TRACK",
    "CI",
    "GITHUB_ACTIONS",
    "GITLAB_CI",
    "ZEDBEE_TELEMETRY_CONTEXT",
  ])
    vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllEnvs());

/** A store with this many events waiting to be sent. */
function waiting(count: number): TelemetryStore {
  const root = mkdtempSync(join(tmpdir(), "telemetry-sender-"));
  roots.push(root);
  const store = new TelemetryStore(join(root, "state"));
  for (let index = 0; index < count; index++)
    startTelemetry({
      command: "doctor",
      env: {},
      store,
      launch: () => {},
    }).finish(0);
  expect(store.pending()).toHaveLength(count);
  return store;
}

it.each(["ZEDBEE_TELEMETRY_DISABLED", "DO_NOT_TRACK"])(
  "sends nothing when %s is set",
  async (name) => {
    const store = waiting(1);
    vi.stubEnv(name, "1");
    const send = vi.fn(() => Promise.resolve(true));
    await drainTelemetry(store, new AbortController().signal, send);
    expect(send).not.toHaveBeenCalled();
  },
);

it("stops between requests when telemetry is turned off", async () => {
  const store = waiting(25);
  const send = vi.fn(() => {
    vi.stubEnv("ZEDBEE_TELEMETRY_DISABLED", "1");
    return Promise.resolve(true);
  });
  await drainTelemetry(store, new AbortController().signal, send);
  expect(send).toHaveBeenCalledTimes(1);
});

it("clears details whose event is gone", async () => {
  const store = waiting(0);
  store.initialize();
  const { path } = new TelemetryDetailsStore(store.directory);
  mkdirSync(path, { mode: 0o700 });
  const orphan = join(path, `${randomUUID()}.json`);
  writeFileSync(orphan, "{}", { mode: 0o600 });
  const old = new Date(Date.now() - 2 * LIMITS.telemetry.temporaryFileMs);
  utimesSync(orphan, old, old);
  await drainTelemetry(store, new AbortController().signal, () =>
    Promise.resolve(true),
  );
  expect(existsSync(orphan)).toBe(false);
});
