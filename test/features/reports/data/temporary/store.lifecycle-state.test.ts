import {
  lstat,
  mkdir,
  readFile,
  readdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTemporaryReportStore } from "../../../../../src/features/reports/data/temporary/store.js";
import { filesystemControl, resetStoreMocks } from "./store-mocks.js";
import {
  REPORT_NAME,
  LOCK_FILE_NAME,
  fixture,
  type StoredState,
  storedState,
  repositoryDirectory,
} from "./store-fixture.js";

vi.mock("node:crypto", async (importOriginal) =>
  (await import("./store-mocks.js")).mockStoreCrypto(importOriginal),
);

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./store-mocks.js")).mockStoreFilesystem(importOriginal),
);

afterEach(resetStoreMocks);

describe("temporary report store", () => {
  it("warns when the first timing file is a symlink", async () => {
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
    const directory = await repositoryDirectory(repositoryRoot, temporaryRoot);
    await unlink(join(directory, ".scan-timing.json"));
    await symlink(
      join(directory, "outside"),
      join(directory, ".scan-timing.json"),
    );
    const result = await store.maintain({ repositoryRoot, maxAgeMs: 10000 });
    expect(
      result.warnings.some(
        (item) => item.code === "TEMP_REPORT_CLEANUP_FAILED",
      ),
    ).toBe(true);
  });

  it.each(["missing", "corrupt"] as const)(
    "warns for %s state and never adopts or removes unknown entries",
    async (stateKind) => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const created = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
        json: "must remain unknown\n",
      });
      expect(created.reportPath).toBeDefined();
      const state = await storedState(created.reportPath!);
      if (stateKind === "missing") {
        await unlink(state.path);
      } else {
        await writeFile(state.path, "{not valid json", { mode: 0o600 });
      }
      const unknownPath = join(dirname(created.reportPath!), "unknown-entry");
      await writeFile(unknownPath, "untouched", { mode: 0o600 });

      const maintained = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
      });

      expect(maintained.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "TEMP_REPORT_CLEANUP_FAILED" }),
        ]),
      );
      await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
        "must remain unknown\n",
      );
      await expect(readFile(unknownPath, "utf8")).resolves.toBe("untouched");
      expect((await storedState(created.reportPath!)).value.reports).toEqual(
        [],
      );
    },
  );

  it("treats oversized lifecycle state as corrupt without deleting a report", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "must survive oversized state\n",
    });
    const state = await storedState(created.reportPath!);
    await writeFile(
      state.path,
      `${JSON.stringify(state.value)}${" ".repeat(1024 * 1024)}`,
      { mode: 0o600 },
    );

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(maintained.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "TEMP_REPORT_CLEANUP_FAILED" }),
      ]),
    );
    expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
      true,
    );
    await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
      "must survive oversized state\n",
    );
  });

  it("treats an over-count lifecycle as corrupt without deleting a report", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "must survive too many records\n",
    });
    const state = await storedState(created.reportPath!);
    const reports = [
      { fileName: basename(created.reportPath!), createdGeneration: 1 },
      ...Array.from({ length: 10_000 }, (_, index) => ({
        fileName: `zedbee-scan-report-19700101000000-${index + 2}.json`,
        createdGeneration: 1,
      })),
    ];
    const serialized = `${JSON.stringify({
      schemaVersion: 1,
      generation: 1,
      reports,
    })}\n`;
    expect(Buffer.byteLength(serialized)).toBeLessThan(1024 * 1024);
    await writeFile(state.path, serialized, { mode: 0o600 });

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(maintained.warnings).not.toHaveLength(0);
    expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
      true,
    );
    await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
      "must survive too many records\n",
    );
  });

  it.each(["../outside.json", "/absolute/outside.json"])(
    "ignores corrupt tracked path %s without presenting it as a cleanup target",
    async (fileName) => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const created = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
        json: "known report\n",
      });
      const state = await storedState(created.reportPath!);
      const outside = join(dirname(temporaryRoot), "outside.json");
      await writeFile(outside, "untouched");
      await writeFile(
        state.path,
        `${JSON.stringify({
          schemaVersion: 1,
          generation: 1,
          reports: [{ fileName, createdGeneration: 1 }],
        })}\n`,
      );

      const maintained = await store.maintain({
        repositoryRoot,
        maxAgeMs: 0,
      });

      expect(maintained.warnings).not.toHaveLength(0);
      expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
        true,
      );
      await expect(readFile(outside, "utf8")).resolves.toBe("untouched");
      await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
        "known report\n",
      );
    },
  );

  it("never follows lifecycle state symlinks", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "tracked locally\n",
    });
    const state = await storedState(created.reportPath!);
    const outsideState = join(dirname(temporaryRoot), "outside-state.json");
    await writeFile(outsideState, `${JSON.stringify(state.value)}\n`, {
      mode: 0o600,
    });
    await unlink(state.path);
    await symlink(outsideState, state.path);

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
    });

    expect(maintained.warnings).not.toHaveLength(0);
    expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
      true,
    );
    await expect(readFile(created.reportPath!, "utf8")).resolves.toBe(
      "tracked locally\n",
    );
    await expect(readFile(outsideState, "utf8")).resolves.toBe(
      `${JSON.stringify(state.value)}\n`,
    );
  });

  it("rolls back a new report when lifecycle state cannot be replaced", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "initial\n",
    });
    const state = await storedState(created.reportPath!);
    await unlink(state.path);
    await mkdir(state.path);

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "must roll back\n",
    });

    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "TEMP_REPORT_WRITE_FAILED" }),
      ]),
    );
    const reportNames = (await readdir(dirname(created.reportPath!))).filter(
      (entry) => REPORT_NAME.test(entry),
    );
    expect(reportNames).toEqual([basename(created.reportPath!)]);
    expect((await lstat(state.path)).isDirectory()).toBe(true);
  });

  it("treats a report listed twice as corrupt without deleting it", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 0,
      json: "listed twice",
    });
    const state = await storedState(created.reportPath!);
    const [report] = state.value.reports;
    await writeFile(
      state.path,
      JSON.stringify({ schemaVersion: 2, reports: [report, report] }),
    );

    const maintained = await store.maintain({ repositoryRoot, maxAgeMs: 0 });

    expect(maintained.warnings).toHaveLength(1);
    expect(await readFile(created.reportPath!, "utf8")).toBe("listed twice");
  });

  it("refuses a report that would exceed the lifecycle record bound", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const initial = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "existing unknown file\n",
    });
    const state = await storedState(initial.reportPath!);
    const reports = Array.from({ length: 10_000 }, (_, index) => ({
      fileName: `zedbee-scan-report-19700101000000-${index + 2}.json`,
      createdGeneration: 1,
    }));
    await writeFile(
      state.path,
      `${JSON.stringify({ schemaVersion: 1, generation: 1, reports })}\n`,
      { mode: 0o600 },
    );

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "must not become untracked\n",
      diagnostics: true,
    });

    expect(maintained.diagnostics?.write).toBe("capacity-refused");
    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "TEMP_REPORT_WRITE_FAILED" }),
      ]),
    );
    const persisted = JSON.parse(
      await readFile(state.path, "utf8"),
    ) as StoredState;
    expect(persisted.schemaVersion).toBe(2);
    expect(persisted.reports).toHaveLength(10_000);
    const reportNames = (await readdir(dirname(initial.reportPath!))).filter(
      (entry) => REPORT_NAME.test(entry),
    );
    expect(reportNames).toEqual([basename(initial.reportPath!)]);
  });

  it("serializes two concurrent writers without losing either lifecycle entry", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const firstJson = `${"a".repeat(512 * 1024)}\n`;
    const secondJson = `${"b".repeat(512 * 1024)}\n`;

    const [first, second] = await Promise.all([
      store.maintain({ repositoryRoot, maxAgeMs: 86_400_000, json: firstJson }),
      store.maintain({
        repositoryRoot,
        maxAgeMs: 86_400_000,
        json: secondJson,
      }),
    ]);

    expect(first.reportPath).toBeDefined();
    expect(second.reportPath).toBeDefined();
    expect(first.reportPath).not.toBe(second.reportPath);
    await expect(readFile(first.reportPath!, "utf8")).resolves.toBe(firstJson);
    await expect(readFile(second.reportPath!, "utf8")).resolves.toBe(
      secondJson,
    );
    const state = (await storedState(first.reportPath!)).value;
    expect(state.schemaVersion).toBe(2);
    expect(state.reports.map((report) => report.fileName).sort()).toEqual(
      [basename(first.reportPath!), basename(second.reportPath!)].sort(),
    );
  });

  it("rejects a nonempty lock without deleting it or changing lifecycle state", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const created = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "existing\n",
    });
    const state = await storedState(created.reportPath!);
    const stateBefore = await readFile(state.path, "utf8");
    const lockPath = join(dirname(created.reportPath!), LOCK_FILE_NAME);
    await writeFile(lockPath, "held by another process", {
      flag: "w",
      mode: 0o600,
    });
    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "must not be written\n",
    });

    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toContainEqual(
      expect.objectContaining({ code: "TEMP_REPORT_WRITE_FAILED" }),
    );
    await expect(readFile(lockPath, "utf8")).resolves.toBe(
      "held by another process",
    );
    await expect(readFile(state.path, "utf8")).resolves.toBe(stateBefore);
    const reportNames = (await readdir(dirname(created.reportPath!))).filter(
      (entry) => REPORT_NAME.test(entry),
    );
    expect(reportNames).toEqual([basename(created.reportPath!)]);
  });

  it("retains the same coordination inode across writes and never unlinks it", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });
    const initial = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "initial\n",
    });
    const lockPath = join(dirname(initial.reportPath!), LOCK_FILE_NAME);
    const before = await lstat(lockPath);
    filesystemControl.unlinkFailures.set(lockPath, "EPERM");
    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "next\n",
    });
    expect(maintained.reportPath).toBeDefined();
    expect(maintained.warnings).toEqual([]);
    const after = await lstat(lockPath);
    expect([after.dev, after.ino, after.size]).toEqual([
      before.dev,
      before.ino,
      0,
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic lock without touching its target",
    async () => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const initial = await store.maintain({
        repositoryRoot,
        maxAgeMs: 86_400_000,
        json: "initial\n",
      });
      const lockPath = join(dirname(initial.reportPath!), LOCK_FILE_NAME);
      const target = join(temporaryRoot, "outside-lock");
      await writeFile(target, "outside");
      await unlink(lockPath);
      await symlink(target, lockPath);
      const maintained = await store.maintain({
        repositoryRoot,
        maxAgeMs: 86_400_000,
        json: "blocked\n",
      });
      expect(maintained.reportPath).toBeUndefined();
      expect(maintained.warnings).toContainEqual(
        expect.objectContaining({ code: "TEMP_REPORT_WRITE_FAILED" }),
      );
      await expect(readFile(target, "utf8")).resolves.toBe("outside");
      expect((await lstat(lockPath)).isSymbolicLink()).toBe(true);
    },
  );
});
