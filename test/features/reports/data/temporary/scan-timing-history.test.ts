import {
  mkdtemp,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  acquireLock,
  releaseLock,
} from "../../../../../src/features/reports/data/temporary/lock.js";
import { LIMITS } from "../../../../../src/shared/settings/limits.js";
import { fixture, repositoryDirectory } from "./store-fixture.js";
import { createTemporaryReportStore } from "../../../../../src/features/reports/data/temporary/store.js";

it("returns only fresh timing history for the same scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "zedbee-timing-test-"));
  try {
    let now = 100_000;
    const store = createTemporaryReportStore({
      temporaryRoot: root,
      now: () => now,
    });
    const request = {
      repositoryRoot: root,
      maxAgeMs: 10_000,
      scope: "a".repeat(64),
    };
    expect(await store.readTiming(request)).toBeUndefined();
    await store.writeTiming({ ...request, durationMs: 12_345 });
    expect(await store.readTiming(request)).toBe(12_345);
    expect(
      await store.readTiming({ ...request, scope: "b".repeat(64) }),
    ).toBeUndefined();
    now -= 1;
    expect(await store.readTiming(request)).toBeUndefined();
    now += 10_002;
    expect(await store.readTiming(request)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("ignores malformed and symlinked timing records without following them", async () => {
  const root = await mkdtemp(join(tmpdir(), "zedbee-timing-test-"));
  try {
    const store = createTemporaryReportStore({ temporaryRoot: root });
    const request = {
      repositoryRoot: root,
      maxAgeMs: 60_000,
      scope: "a".repeat(64),
    };
    await store.writeTiming({ ...request, durationMs: 4000 });
    const user = (await readdir(root)).find((name) =>
      name.startsWith("zedbee-"),
    )!;
    const repo = (await readdir(join(root, user)))[0]!;
    const file = join(root, user, repo, ".scan-timing.json");
    await writeFile(file, "not json");
    expect(await store.readTiming(request)).toBeUndefined();
    await unlink(file);
    await symlink(join(root, "outside"), file);
    await writeFile(
      join(root, "outside"),
      JSON.stringify({
        schemaVersion: 1,
        scope: request.scope,
        createdAtMs: Date.now(),
        durationMs: 4000,
      }),
    );
    expect(await store.readTiming(request)).toBeUndefined();
    expect(
      await store.readTiming({ ...request, scope: "invalid" }),
    ).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("skips the timing estimate instead of waiting for a busy folder", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  const store = createTemporaryReportStore({ temporaryRoot });
  const request = { repositoryRoot, maxAgeMs: 60_000, scope: "a".repeat(64) };
  await store.writeTiming({ ...request, durationMs: 4_000 });
  const warnings: Parameters<typeof acquireLock>[1] = [];
  const lock = await acquireLock(
    await repositoryDirectory(repositoryRoot, temporaryRoot),
    warnings,
  );
  const started = performance.now();
  try {
    expect(await store.readTiming(request)).toBeUndefined();
  } finally {
    await releaseLock(lock, warnings);
  }
  expect(performance.now() - started).toBeLessThan(
    LIMITS.reports.lockTimeoutMs,
  );
  expect(await store.readTiming(request)).toBe(4_000);
});
