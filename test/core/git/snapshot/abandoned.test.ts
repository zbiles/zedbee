import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeAbandonedSnapshots } from "../../../../src/core/git/snapshot/abandoned.js";
import { LIMITS } from "../../../../src/shared/settings/limits.js";

const HOUR = 3_600_000;
let temporary: string;

beforeEach(async () => {
  temporary = await realpath(
    await mkdtemp(join(tmpdir(), "zedbee-abandoned-test-")),
  );
  vi.stubEnv("TMPDIR", temporary);
  vi.stubEnv("TEMP", temporary);
});
afterEach(() => vi.unstubAllEnvs());

async function folder(name: string, ageHours: number): Promise<void> {
  const path = join(temporary, name);
  await mkdir(join(path, "target"), { recursive: true });
  await writeFile(join(path, "target/a.ts"), "export {};\n");
  const time = new Date(Date.now() - ageHours * HOUR);
  await utimes(path, time, time);
}

it("removes only snapshots older than a day", async () => {
  await folder("zedbee-snapshot-old", 25);
  await folder("zedbee-snapshot-new", 23);
  await folder("other-old", 100);
  await removeAbandonedSnapshots();
  expect((await readdir(temporary)).sort()).toEqual([
    "other-old",
    "zedbee-snapshot-new",
  ]);
});

it("leaves a link and what it points to", async () => {
  await folder("kept", 100);
  await symlink(
    join(temporary, "kept"),
    join(temporary, "zedbee-snapshot-link"),
  );
  await removeAbandonedSnapshots(Date.now() + 100 * HOUR);
  expect((await lstat(join(temporary, "kept/target/a.ts"))).isFile()).toBe(
    true,
  );
  expect(await readdir(temporary)).toContain("zedbee-snapshot-link");
});

it("removes a large backlog over several scans", async () => {
  const { perScan } = LIMITS.abandonedSnapshots;
  for (let index = 0; index < perScan + 1; index++)
    await folder(`zedbee-snapshot-${index}`, 48);
  await removeAbandonedSnapshots();
  expect(await readdir(temporary)).toHaveLength(1);
  await removeAbandonedSnapshots();
  expect(await readdir(temporary)).toEqual([]);
});
