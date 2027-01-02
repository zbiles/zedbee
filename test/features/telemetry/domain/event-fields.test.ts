import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { startTelemetry } from "../../../../src/features/telemetry/domain/client.js";
import { finishedOutcome } from "../../../../src/features/telemetry/domain/event-fields.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const roots = removedAfterEach();

it.each([
  ["scan", 0, undefined, "pass"],
  ["scan", 1, undefined, "blocked"],
  ["scan", 2, undefined, "incomplete"],
  ["scan", 130, undefined, "cancelled"],
  ["scan", 143, undefined, "cancelled"],
  ["fix", 0, undefined, "preview"],
  ["fix", 0, "applied", "applied"],
  ["fix", 1, "applied", "incomplete"],
  ["doctor", 0, undefined, "completed"],
  ["doctor", 1, undefined, "completed"],
] as const)(
  "%s ending with code %s (reported: %s) is %s",
  (command, code, reported, outcome) => {
    expect(finishedOutcome(command, code, reported)).toBe(outcome);
  },
);

it("says how the scan was started, and reports its end once", () => {
  const root = mkdtempSync(join(tmpdir(), "telemetry-fields-"));
  roots.push(root);
  const store = new TelemetryStore(join(root, "state"));
  const client = startTelemetry({
    command: "scan",
    scanMode: "base",
    hookInvocation: true,
    outputFormat: "json",
    env: {},
    store,
    launch: () => {},
  });
  client.finish(0);
  client.finish(1);

  const shared = {
    scan_mode: "base",
    invocation_source: "git_hook",
    output_format: "json",
  };
  expect(store.pending()).toMatchObject([
    { ...shared, event: "scan_started" },
    { ...shared, event: "scan_finished", outcome: "pass" },
  ]);
});
