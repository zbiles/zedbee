import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTemporaryReportStore } from "../../../../../src/features/reports/data/temporary/store.js";
import { syncTemporaryReportDirectory } from "../../../../../src/features/reports/data/temporary/filesystem.js";
import {
  filesystemControl,
  resetStoreMocks,
  uuidControl,
} from "./store-mocks.js";
import {
  REPORT_NAME,
  LOCK_FILE_NAME,
  fixture,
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
  it("maintains reports when Windows cannot open directory handles", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    filesystemControl.rejectNumericDirectoryOpen = true;
    const store = createTemporaryReportStore({
      temporaryRoot,
      platform: "win32",
    } as never);

    const maintained = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "windows\n",
    });

    expect(maintained.reportPath).toBeDefined();
    expect(maintained.warnings).toEqual([]);
    await expect(readFile(maintained.reportPath!, "utf8")).resolves.toBe(
      "windows\n",
    );
  });

  it("isolates identical repositories in stable safe per-user namespaces", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const rootUser = createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: 0, username: "root" },
    });
    const firstUser = createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: 501, username: "../unsafe\n\u001b\u202e" },
    });
    const secondUser = createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: 502, username: "same-name" },
    });
    const windowsUser = createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: -1, username: "../unsafe\n\u001b\u202e" },
    });

    const [rootResult, firstResult, secondResult, windowsResult] =
      await Promise.all([
        rootUser.maintain({
          repositoryRoot,
          maxAgeMs: 86_400_000,
          json: "root\n",
        }),
        firstUser.maintain({
          repositoryRoot,
          maxAgeMs: 86_400_000,
          json: "one\n",
        }),
        secondUser.maintain({
          repositoryRoot,
          maxAgeMs: 86_400_000,
          json: "two\n",
        }),
        windowsUser.maintain({
          repositoryRoot,
          maxAgeMs: 86_400_000,
          json: "windows\n",
        }),
      ]);

    expect(dirname(dirname(rootResult.reportPath!))).toBe(
      join(await realpath(temporaryRoot), "zedbee-u0"),
    );
    expect(dirname(dirname(firstResult.reportPath!))).toBe(
      join(await realpath(temporaryRoot), "zedbee-u501"),
    );
    expect(dirname(dirname(secondResult.reportPath!))).toBe(
      join(await realpath(temporaryRoot), "zedbee-u502"),
    );
    expect(dirname(dirname(windowsResult.reportPath!))).toBe(
      join(
        await realpath(temporaryRoot),
        "zedbee-user-349cba25e10ca9392b5a0733e36b4443",
      ),
    );
    expect(
      new Set([
        rootResult.reportPath,
        firstResult.reportPath,
        secondResult.reportPath,
        windowsResult.reportPath,
      ]),
    ).toHaveLength(4);
    expect((await readdir(temporaryRoot)).join("\n")).not.toContain("unsafe");
  });

  it("skips unsupported Windows directory fsync without masking POSIX errors", async () => {
    const { temporaryRoot } = await fixture();
    const missingDirectory = join(temporaryRoot, "does-not-exist");

    await expect(
      syncTemporaryReportDirectory(missingDirectory, "win32"),
    ).resolves.toBeUndefined();
    await expect(
      syncTemporaryReportDirectory(missingDirectory, "darwin"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes exact JSON into a compact private layout with a readable scan name", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const canonicalRepositoryRoot = await realpath(repositoryRoot);
    const canonicalTemporaryRoot = await realpath(temporaryRoot);
    const expectedHash = createHash("sha256")
      .update("zedbee-temporary-reports:kernel-lock-v2\0", "utf8")
      .update(canonicalRepositoryRoot, "utf8")
      .digest("hex")
      .slice(0, 32);
    const json = '{"findings":[{"message":"exact bytes"}]}\n';
    const now = new Date(2026, 7, 28, 11, 32, 45).getTime();

    const result = await createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: 501, username: "person" },
      now: () => now,
    }).maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json,
    });

    expect(result.reportPath).toBeDefined();
    expect(result.warnings).toEqual([]);
    const reportPath = result.reportPath!;
    const repositoryDirectory = dirname(reportPath);
    expect(basename(repositoryDirectory)).toBe(expectedHash);
    expect(dirname(dirname(repositoryDirectory))).toBe(canonicalTemporaryRoot);
    expect(basename(dirname(repositoryDirectory))).toBe("zedbee-u501");
    expect(basename(reportPath)).toBe("zedbee-scan-report-20260828113245.json");
    await expect(readFile(reportPath, "utf8")).resolves.toBe(json);

    const entries = await readdir(repositoryDirectory);
    const stateName = entries.find((entry) => !REPORT_NAME.test(entry));
    expect(stateName).toBeDefined();
    const state = await readFile(join(repositoryDirectory, stateName!), "utf8");
    expect(entries.join("\n")).not.toContain(basename(repositoryRoot));
    expect(state).not.toContain(basename(repositoryRoot));
    expect(state).not.toContain(canonicalRepositoryRoot);

    if (process.platform !== "win32") {
      expect((await stat(repositoryDirectory)).mode & 0o777).toBe(0o700);
      expect((await stat(reportPath)).mode & 0o777).toBe(0o600);
      expect(
        (await stat(join(repositoryDirectory, stateName!))).mode & 0o777,
      ).toBe(0o600);
    }
  });

  it("brands fix plans and adds a suffix only after a same-second collision", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const now = new Date(2026, 7, 28, 11, 32, 45).getTime();
    const store = createTemporaryReportStore({
      temporaryRoot,
      userIdentity: { uid: 501, username: "person" },
      now: () => now,
    });

    const first = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      reportKind: "fix-plan",
      json: "first\n",
    });
    const second = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      reportKind: "fix-plan",
      json: "second\n",
    });

    expect(basename(first.reportPath!)).toBe(
      "zedbee-fix-plan-20260828113245.json",
    );
    expect(basename(second.reportPath!)).toBe(
      "zedbee-fix-plan-20260828113245-2.json",
    );
    await expect(readFile(first.reportPath!, "utf8")).resolves.toBe("first\n");
    await expect(readFile(second.reportPath!, "utf8")).resolves.toBe(
      "second\n",
    );
  });

  it("continues allocating readable suffixes beyond sixteen same-second reports", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const now = new Date(2026, 7, 28, 11, 32, 45).getTime();
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => now,
    });

    const reports = [];
    for (let index = 0; index < 17; index += 1) {
      reports.push(
        await store.maintain({
          repositoryRoot,
          maxAgeMs: 86_400_000,
          reportKind: "fix-plan",
          json: `${index}\n`,
        }),
      );
    }

    expect(reports.every((report) => report.warnings.length === 0)).toBe(true);
    expect(basename(reports[16]!.reportPath!)).toBe(
      "zedbee-fix-plan-20260828113245-17.json",
    );
  });

  it("does not publish a report path beneath an unsafe display root", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const unsafeRoot = join(temporaryRoot, "unsafe\u202e-root");
    await mkdir(unsafeRoot);

    const maintained = await createTemporaryReportStore({
      temporaryRoot: unsafeRoot,
    }).maintain({ repositoryRoot, maxAgeMs: 86_400_000, json: "complete\n" });

    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toContainEqual(
      expect.objectContaining({ code: "TEMP_REPORT_WRITE_FAILED" }),
    );
    expect(maintained.warnings.every((item) => item.path === undefined)).toBe(
      true,
    );
  });

  it("initializes a pristine managed directory without a cleanup warning", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();

    const maintained = await createTemporaryReportStore({
      temporaryRoot,
    }).maintain({ repositoryRoot, maxAgeMs: 86_400_000 });

    expect(maintained.warnings).toEqual([]);
    const managedDirectory = await repositoryDirectory(
      repositoryRoot,
      temporaryRoot,
    );
    expect(await readdir(managedDirectory)).toEqual([
      ".lifecycle.json",
      LOCK_FILE_NAME,
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "makes an existing report folder private again",
    async () => {
      const { repositoryRoot, temporaryRoot } = await fixture();
      const store = createTemporaryReportStore({ temporaryRoot });
      const request = { repositoryRoot, maxAgeMs: 86_400_000 };
      const { reportPath } = await store.maintain({ ...request, json: "{}" });
      const folder = dirname(reportPath!);
      await chmod(folder, 0o755);
      await store.maintain(request);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
    },
  );

  it("uses a fresh report name without overwriting earlier bytes", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const store = createTemporaryReportStore({ temporaryRoot });

    const first = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "first\n",
    });
    const second = await store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json: "second\n",
    });

    expect(first.reportPath).toBeDefined();
    expect(second.reportPath).toBeDefined();
    expect(second.reportPath).not.toBe(first.reportPath);
    await expect(readFile(first.reportPath!, "utf8")).resolves.toBe("first\n");
    await expect(readFile(second.reportPath!, "utf8")).resolves.toBe(
      "second\n",
    );
  });

  it("never overwrites a destination introduced while a report is being published", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const now = new Date(2026, 7, 28, 11, 32, 45).getTime();
    const store = createTemporaryReportStore({
      temporaryRoot,
      now: () => now,
    });
    await store.maintain({ repositoryRoot, maxAgeMs: 86_400_000 });
    const managedDirectory = await repositoryDirectory(
      repositoryRoot,
      temporaryRoot,
    );
    const firstUuid = "11111111-1111-4111-8111-111111111111";
    const stateWriteUuid = "22222222-2222-4222-8222-222222222222";
    uuidControl.values.push(firstUuid, stateWriteUuid);
    const racerContents = "destination owned by racing writer\n";
    const racerTemporary = join(managedDirectory, ".racer.tmp");
    const json = `${"report payload".repeat(350_000)}\n`;
    const maintenance = store.maintain({
      repositoryRoot,
      maxAgeMs: 86_400_000,
      json,
    });
    const collision = (async (): Promise<string> => {
      const exclusiveLinkTemporary = `.report-${firstUuid}.tmp`;
      for (;;) {
        const entries = await readdir(managedDirectory);
        if (entries.includes(exclusiveLinkTemporary)) {
          const collisionPath = join(
            managedDirectory,
            "zedbee-scan-report-20260828113245.json",
          );
          await writeFile(racerTemporary, racerContents, {
            flag: "wx",
            mode: 0o600,
          });
          await rename(racerTemporary, collisionPath);
          return collisionPath;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();

    try {
      const collisionPath = await collision;
      const maintained = await maintenance;

      expect(maintained.reportPath).not.toBe(collisionPath);
      await expect(readFile(collisionPath, "utf8")).resolves.toBe(
        racerContents,
      );
      expect(maintained.reportPath).toBe(
        join(managedDirectory, "zedbee-scan-report-20260828113245-2.json"),
      );
      await expect(readFile(maintained.reportPath!, "utf8")).resolves.toBe(
        json,
      );
      expect((await storedState(maintained.reportPath!)).value).toEqual({
        schemaVersion: 2,
        reports: [
          {
            fileName: "zedbee-scan-report-20260828113245-2.json",
            createdAtMs: expect.any(Number),
          },
        ],
      });
      expect(
        (await readdir(managedDirectory)).some((entry) =>
          entry.endsWith(".tmp"),
        ),
      ).toBe(false);
    } finally {
      await maintenance.catch(() => undefined);
    }
  });

  it("rejects a symlinked repository directory without touching its target", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const managedRepositoryDirectory = await repositoryDirectory(
      repositoryRoot,
      temporaryRoot,
    );
    await mkdir(dirname(managedRepositoryDirectory), { mode: 0o700 });
    const outside = join(dirname(temporaryRoot), "outside-symlink-target");
    await mkdir(outside);
    const sentinel = join(outside, "sentinel");
    await writeFile(sentinel, "untouched");
    await symlink(outside, managedRepositoryDirectory);

    const maintained = await createTemporaryReportStore({
      temporaryRoot,
    }).maintain({ repositoryRoot, maxAgeMs: 86_400_000, json: "blocked\n" });

    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toHaveLength(1);
    expect(maintained.warnings[0]).not.toHaveProperty("path");
    await expect(readFile(sentinel, "utf8")).resolves.toBe("untouched");
    expect((await lstat(managedRepositoryDirectory)).isSymbolicLink()).toBe(
      true,
    );
  });

  it("rejects a non-directory managed boundary without changing it", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const managedRepositoryDirectory = await repositoryDirectory(
      repositoryRoot,
      temporaryRoot,
    );
    await mkdir(dirname(managedRepositoryDirectory), { mode: 0o700 });
    await writeFile(managedRepositoryDirectory, "not a directory", {
      mode: 0o600,
    });

    const maintained = await createTemporaryReportStore({
      temporaryRoot,
    }).maintain({ repositoryRoot, maxAgeMs: 86_400_000, json: "blocked\n" });

    expect(maintained.reportPath).toBeUndefined();
    expect(maintained.warnings).toHaveLength(1);
    expect(maintained.warnings[0]).not.toHaveProperty("path");
    await expect(readFile(managedRepositoryDirectory, "utf8")).resolves.toBe(
      "not a directory",
    );
  });

  it("returns deeply immutable results and warnings", async () => {
    const { repositoryRoot, temporaryRoot } = await fixture();
    const maintained = await createTemporaryReportStore({
      temporaryRoot,
    }).maintain({ repositoryRoot, maxAgeMs: 86_400_000 });

    expect(Object.isFrozen(maintained)).toBe(true);
    expect(Object.isFrozen(maintained.warnings)).toBe(true);
    expect(maintained.warnings).toEqual([]);
    expect(maintained.warnings.every((item) => Object.isFrozen(item))).toBe(
      true,
    );
  });
});
