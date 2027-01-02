import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TelemetryDetailsStore } from "../../../../src/features/telemetry/data/details-store.js";
import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const roots = removedAfterEach();
const { queuedEvents, queueBytes, retentionMs, temporaryFileMs } =
  LIMITS.telemetry;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "telemetry-cleanup-"));
  roots.push(root);
  const details = new TelemetryDetailsStore(root);
  mkdirSync(details.path, { mode: 0o700 });
  /** Adds a saved file of this age and returns its event id. */
  const add = (ageMs: number, { extension = "json", bytes = 1 } = {}) => {
    const id = randomUUID();
    const path = join(details.path, `${id}.${extension}`);
    writeFileSync(path, "x".repeat(bytes), { mode: 0o600 });
    const time = new Date(Date.now() - ageMs);
    utimesSync(path, time, time);
    return id;
  };
  const left = () =>
    readdirSync(details.path)
      .map((name) => name.slice(0, name.lastIndexOf(".")))
      .sort();
  return { details, add, left };
}

it("deletes details older than the time events are kept", () => {
  const { details, add, left } = fixture();
  add(retentionMs + 60_000);
  const kept = add(retentionMs - 60_000);
  details.prune();
  expect(left()).toEqual([kept]);
});

it("deletes unfinished files only once their writer must be gone", () => {
  const { details, add, left } = fixture();
  add(temporaryFileMs + 10_000, { extension: "tmp" });
  const kept = add(0, { extension: "tmp" });
  details.prune();
  expect(left()).toEqual([kept]);
});

it("deletes details without an event, except ones just written", () => {
  const { details, add, left } = fixture();
  add(temporaryFileMs + 10_000);
  const justWritten = add(0);
  const pending = add(temporaryFileMs + 10_000);
  details.prune([pending]);
  expect(left()).toEqual([justWritten, pending].sort());
});

it("keeps the newest files when there are too many", () => {
  const { details, add, left } = fixture();
  const ids = Array.from({ length: queuedEvents + 5 }, (_, index) =>
    add(index * 1_000),
  );
  details.prune();
  expect(left()).toEqual(ids.slice(0, queuedEvents).sort());
});

it("keeps the newest files when they take too much space", () => {
  const { details, add, left } = fixture();
  const bytes = queueBytes / 4;
  const ids = Array.from({ length: 6 }, (_, index) =>
    add(index * 1_000, { bytes }),
  );
  details.prune();
  expect(left()).toEqual(ids.slice(0, 4).sort());
});
