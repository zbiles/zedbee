import { execFile } from "node:child_process";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import {
  acquireLock,
  releaseLock,
} from "../../../../../src/features/reports/data/temporary/lock.js";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTemporaryReportStore } from "../../../../../src/features/reports/data/temporary/store.js";
import { rollbackReport } from "../../../../../src/features/reports/data/temporary/report-files.js";
import { filesystemControl, resetStoreMocks } from "./store-mocks.js";
import { fixture, storedState } from "./store-fixture.js";

vi.mock("node:crypto", async (importOriginal) =>
  (await import("./store-mocks.js")).mockStoreCrypto(importOriginal),
);

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./store-mocks.js")).mockStoreFilesystem(importOriginal),
);

const execFileAsync = promisify(execFile);

afterEach(resetStoreMocks);

describe("temporary report store", () => {
  it("treats a timing file before the first maintenance as normal", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => 1000,
    });
    await store.writeTiming({
      repositoryRoot,
      maxAgeMs: 10000,
      scope: "a".repeat(64),
      durationMs: 20,
    });
    const result = await store.maintain({ repositoryRoot, maxAgeMs: 10000 });
    expect(result.warnings).toEqual([]);
  });

  it("reclaims another checkout's report only after its originating retention", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const other = join(dirname(repositoryRoot), "other-repository");
    await mkdir(other);
    let clock = 1000;
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => clock,
    });
    const long = await store.maintain({
      repositoryRoot,
      maxAgeMs: 10000,
      json: "long",
    });
    const short = await store.maintain({
      repositoryRoot: other,
      maxAgeMs: 100,
      json: "short",
    });
    clock = 1200;
    for (let i = 0; i < 64; i++)
      await store.maintain({ repositoryRoot, maxAgeMs: 10000 });
    await expect(readFile(short.reportPath!, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(long.reportPath!, "utf8")).resolves.toBe("long");
  });

  it("preserves a report with unknown originating policy during other checkout maintenance", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const other = join(dirname(repositoryRoot), "other-repository");
    await mkdir(other);
    let clock = 1000;
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => clock,
    });
    const legacy = await store.maintain({
      repositoryRoot: other,
      maxAgeMs: 100,
      json: "legacy",
    });
    const scheduler = join(
      dirname(dirname(legacy.reportPath!)),
      ".report-scheduler-v1",
    );
    for (const entry of await readdir(scheduler))
      if (entry.startsWith("slot-")) await unlink(join(scheduler, entry));
    clock = 1200;
    for (let i = 0; i < 64; i++)
      await store.maintain({ repositoryRoot, maxAgeMs: 100 });
    await expect(readFile(legacy.reportPath!, "utf8")).resolves.toBe("legacy");
  });

  it("retries a busy foreign checkout without touching an untracked file", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const other = join(dirname(repositoryRoot), "busy-repository");
    await mkdir(other);
    let clock = 1000;
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => clock,
    });
    const report = await store.maintain({
      repositoryRoot: other,
      maxAgeMs: 100,
      json: "tracked",
    });
    const unknown = join(dirname(report.reportPath!), "unknown.json");
    await writeFile(unknown, "leave alone");
    const warnings: Parameters<typeof acquireLock>[1] = [];
    const lock = await acquireLock(dirname(report.reportPath!), warnings);
    clock = 1200;
    try {
      for (let i = 0; i < 64; i++)
        await store.maintain({ repositoryRoot, maxAgeMs: 100 });
      await expect(readFile(report.reportPath!, "utf8")).resolves.toBe(
        "tracked",
      );
    } finally {
      await releaseLock(lock, warnings);
    }
    for (let i = 0; i < 64; i++)
      await store.maintain({ repositoryRoot, maxAgeMs: 100 });
    await expect(readFile(report.reportPath!, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(unknown, "utf8")).resolves.toBe("leave alone");
  });

  it.each(["symlink", "directory"] as const)(
    "leaves a tracked report replaced by a %s untouched",
    async (replacement) => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const created = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
        json: "replace me\n",
      });
      await unlink(created.reportPath!);
      const outside = join(dirname(temporaryRoot), "outside-report");
      await writeFile(outside, "untouched");
      if (replacement === "symlink") {
        await symlink(outside, created.reportPath!);
      } else {
        await mkdir(created.reportPath!);
      }

      const maintained = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
      });

      expect(maintained.warnings).not.toHaveLength(0);
      expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
        true,
      );
      await expect(readFile(outside, "utf8")).resolves.toBe("untouched");
      const replacementMetadata = await lstat(created.reportPath!);
      expect(
        replacement === "symlink"
          ? replacementMetadata.isSymbolicLink()
          : replacementMetadata.isDirectory(),
      ).toBe(true);
      expect((await storedState(created.reportPath!)).value.reports).toEqual([
        {
          fileName: basename(created.reportPath!),
          createdAtMs: expect.any(Number),
        },
      ]);
    },
  );

  it("drops a missing tracked file without presenting it as a cleanup failure", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "vanishes before cleanup\n",
    });
    await unlink(created.reportPath!);

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(maintained.warnings).toEqual([]);
    expect((await storedState(created.reportPath!)).value.reports).toEqual([]);
  });

  it("retains a tracked report after a transient lstat failure and retries later", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "retry validation\n",
    });
    filesystemControl.lstatFailures.set(created.reportPath!, "EIO");

    const failed = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(failed.warnings).toContainEqual(
      expect.objectContaining({
        code: "TEMP_REPORT_CLEANUP_FAILED",
        message: expect.stringContaining("could not be validated"),
      }),
    );
    expect(failed.warnings.every((item) => item.path === undefined)).toBe(true);
    await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
      "retry validation\n",
    );
    expect((await storedState(created.reportPath!)).value.reports).toEqual([
      {
        fileName: basename(created.reportPath!),
        createdAtMs: expect.any(Number),
      },
    ]);

    const retried = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(retried.warnings).toEqual([]);
    await expect(lstat(created.reportPath!)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await storedState(created.reportPath!)).value.reports).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin")(
    "retains a permission-denied report for successful cleanup retry",
    async () => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const created = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
        json: "immutable report\n",
      });
      await execFileAsync("/usr/bin/chflags", ["uchg", created.reportPath!]);
      try {
        const maintained = await store.maintain({
          repositoryRoot,
          maxAgeMs: 0,
        });
        expect(maintained.warnings).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "TEMP_REPORT_CLEANUP_FAILED",
              path: created.reportPath,
            }),
          ]),
        );
        await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
          "immutable report\n",
        );
        expect((await storedState(created.reportPath!)).value.reports).toEqual([
          {
            fileName: basename(created.reportPath!),
            createdAtMs: expect.any(Number),
          },
        ]);
      } finally {
        await execFileAsync("/usr/bin/chflags", [
          "nouchg",
          created.reportPath!,
        ]);
      }

      const retried = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
      });

      expect(retried.warnings).toEqual([]);
      await expect(stat(created.reportPath!)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await storedState(created.reportPath!)).value).toEqual({
        schemaVersion: 2,
        reports: [],
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not name an expired report after unlink succeeds but directory sync fails",
    async () => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const created = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
        json: "expires\n",
      });
      const directory = dirname(created.reportPath!);
      const state = await storedState(created.reportPath!);
      await writeFile(state.path, JSON.stringify(state.value), "utf8");
      filesystemControl.openFailures.set(directory, "EACCES");
      const maintained = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
      });
      const warning = maintained.warnings.find((item) =>
        item.message.includes("removed report's directory"),
      );
      expect(warning).toBeDefined();
      expect(warning?.path).toBeUndefined();
      await expect(lstat(created.reportPath!)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("removes a report on the first maintenance run after its maximum age", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    let now = Date.UTC(2026, 7, 20, 12);
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => now,
    });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "complete\n",
    });

    now += 86_400_000 - 1;
    await store.maintain({ repositoryRoot, maxAgeMs: 86_400_000 });
    await expect(lstat(created.reportPath!)).resolves.toMatchObject({
      isFile: expect.any(Function),
    });

    now += 1;
    await store.maintain({ repositoryRoot, maxAgeMs: 86_400_000 });
    await expect(lstat(created.reportPath!)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("migrates tracked run-based reports using their existing file time", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const initial = createTemporaryReportStore({ temporaryRoot });
    const created = await initial.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "legacy\n",
    });
    const state = await storedState(created.reportPath!);
    const now = Date.UTC(2026, 7, 20, 12);
    const createdAt = now - 86_400_001;
    await utimes(created.reportPath!, createdAt / 1000, createdAt / 1000);
    await writeFile(
      state.path,
      `${JSON.stringify({
        schemaVersion: 1,
        generation: 1,
        reports: [
          { fileName: basename(created.reportPath!), createdGeneration: 1 },
        ],
      })}\n`,
      { mode: 0o600 },
    );

    const migrated = createTemporaryReportStore({
      temporaryRoot,
      now: () => now,
    });
    await migrated.maintain({ repositoryRoot, maxAgeMs: 86_400_000 });

    await expect(lstat(created.reportPath!)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("dates a run-based report from today when its file time is in the future", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const now = Date.UTC(2026, 7, 20, 12);
    const store = createTemporaryReportStore({ temporaryRoot, now: () => now });
    const request = { repositoryRoot, maxAgeMs: 86_400_000 };
    const { reportPath } = await store.maintain({ ...request, json: "legacy" });
    await utimes(reportPath!, now / 1000 + 500, now / 1000 + 500);
    const fileName = basename(reportPath!);
    await writeFile(
      (await storedState(reportPath!)).path,
      JSON.stringify({
        schemaVersion: 1,
        generation: 1,
        reports: [{ fileName, createdGeneration: 1 }],
      }),
    );

    await store.maintain(request);

    expect((await storedState(reportPath!)).value.reports).toEqual([
      { fileName, createdAtMs: now },
    ]);
  });
});

it("accepts a validated rollback report disappearing before removal", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  const store = createTemporaryReportStore({ temporaryRoot });
  const created = await store.maintain({
    repositoryRoot,
    maxAgeMs: 1000,
    json: "{}",
  });
  filesystemControl.disappearBeforeUnlink.add(created.reportPath!);
  const warnings: Parameters<typeof rollbackReport>[1] = [];
  await rollbackReport(created.reportPath!, warnings);
  expect(warnings).toEqual([]);
  await expect(lstat(created.reportPath!)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("accepts a rollback report already absent before validation", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  const store = createTemporaryReportStore({ temporaryRoot });
  const created = await store.maintain({
    repositoryRoot,
    maxAgeMs: 1000,
    json: "{}",
  });
  await unlink(created.reportPath!);
  const warnings: Parameters<typeof rollbackReport>[1] = [];
  await rollbackReport(created.reportPath!, warnings);
  expect(warnings).toEqual([]);
});

it("drops an expired report that disappears after validation without a warning", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  let now = Date.UTC(2026, 10, 15, 12);
  const store = createTemporaryReportStore({ temporaryRoot, now: () => now });
  const created = await store.maintain({
    repositoryRoot,
    maxAgeMs: 1000,
    json: "{}",
  });
  filesystemControl.disappearBeforeUnlink.add(created.reportPath!);
  now += 1000;
  const result = await store.maintain({
    repositoryRoot,
    maxAgeMs: 1000,
    diagnostics: true,
  });
  expect(result.warnings).toEqual([]);
  expect(result.diagnostics).toMatchObject({
    removedExpired: 0,
    alreadyMissing: 1,
    state: "loaded",
  });
  expect((await storedState(created.reportPath!)).value.reports).toEqual([]);
});

it("reports observed expiry separately from missing files under a later shorter policy", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  let now = Date.UTC(2026, 10, 15, 12);
  const store = createTemporaryReportStore({ temporaryRoot, now: () => now });
  const old = await store.maintain({
    repositoryRoot,
    maxAgeMs: 86_400_000,
    json: '{"private-source":"secret-value"}',
  });
  const missing = await store.maintain({
    repositoryRoot,
    maxAgeMs: 86_400_000,
    json: "{}",
  });
  await unlink(missing.reportPath!);
  now += 21 * 60 * 60 * 1000;
  const preserved = await store.maintain({
    repositoryRoot,
    maxAgeMs: 86_400_000,
    json: "{}",
  });
  expect(await readFile(old.reportPath!, "utf8")).toContain("secret-value");
  expect((preserved as any).diagnostics).toBeUndefined();
  const cleaned = await store.maintain({
    repositoryRoot,
    maxAgeMs: 3_600_000,
    reportKind: "fix-plan",
    diagnostics: true,
  } as any);
  expect((cleaned as any).diagnostics).toEqual({
    schemaVersion: 1,
    protocolVersion: 2,
    effectiveMaxAgeMs: 3_600_000,
    removedExpired: 1,
    alreadyMissing: 1,
    state: "loaded",
    write: "not-requested",
  });
  expect(JSON.stringify((cleaned as any).diagnostics)).not.toMatch(
    /secret|private|zedbee-report|\/tmp/,
  );
  await expect(readFile(old.reportPath!, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readFile(preserved.reportPath!, "utf8")).toBe("{}");
});

it("reports conservative state recovery and keeps unknown files", async () => {
  const { repositoryRoot, temporaryRoot } = await fixture();
  const store = createTemporaryReportStore({ temporaryRoot });
  const first = await store.maintain({
    repositoryRoot,
    maxAgeMs: 1000,
    json: "{}",
  });
  const state = await storedState(first.reportPath!);
  await writeFile(state.path, "corrupt-state");
  const maintained = await store.maintain({
    repositoryRoot,
    maxAgeMs: 0,
    diagnostics: true,
  } as any);
  expect((maintained as any).diagnostics).toMatchObject({
    state: "recovered",
    removedExpired: 0,
    alreadyMissing: 0,
  });
  expect(await readFile(first.reportPath!, "utf8")).toBe("{}");
});
