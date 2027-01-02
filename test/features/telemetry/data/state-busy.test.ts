import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";

const lease = vi.hoisted(() => ({ refusals: 0, attempts: 0 }));
function refuses(): boolean {
  lease.attempts += 1;
  lease.refusals -= 1;
  return lease.refusals >= 0;
}
vi.mock("../../../../src/core/platform/kernel-lease.js", () => ({
  openSynchronousKernelFileLease: () => ({
    acquire: () => !refuses(),
    close() {},
  }),
}));
vi.mock("../../../../src/core/platform/windows/pipe.js", () => ({
  openWindowsStateLease: () => ({ acquire: () => !refuses(), close() {} }),
}));

const directories: string[] = [];
function newStore(): TelemetryStore {
  const directory = mkdtempSync(join(tmpdir(), "zedbee-telemetry-busy-"));
  directories.push(directory);
  return new TelemetryStore(directory);
}
afterEach(() => {
  lease.refusals = 0;
  lease.attempts = 0;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it("saves an event once another command is done saving", () => {
  const store = newStore();
  const { installation_id } = store.initialize();
  lease.refusals = 3;
  store.enqueue({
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
    installation_id,
    scan_mode: "staged",
  });
  expect(store.pending()).toHaveLength(1);
});

it("gives up when the state stays busy", () => {
  const store = newStore();
  store.initialize();
  lease.refusals = Infinity;
  expect(() => store.setEnabled(false)).toThrow(/busy/u);
});

it("does not lock or save again once it is set up", () => {
  const store = newStore();
  const first = store.initialize();
  lease.attempts = 0;
  expect(store.initialize()).toEqual(first);
  expect(lease.attempts).toBe(0);
});
