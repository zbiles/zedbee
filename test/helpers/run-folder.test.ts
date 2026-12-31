import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removedAfterEach } from "./removed-after-each.js";
import { removeAbandonedRunFolders, useRunFolder } from "./run-folder.js";

const folders = removedAfterEach();

async function temporary(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "zedbee-run-folder-"));
  folders.push(folder);
  return folder;
}

it("removes only the folders of runs that have ended", async () => {
  const parent = await temporary();
  const ended = execFileSync(process.execPath, ["-p", "process.pid"], {
    encoding: "utf8",
  }).trim();
  const kept = [`zbtest-${process.pid}-aaaaaa`, "zbtest-notes", "zedbee-other"];
  for (const name of [...kept, `zbtest-${ended}-bbbbbb`]) {
    await mkdir(join(parent, name));
    await writeFile(join(parent, name, "file"), "");
  }

  await removeAbandonedRunFolders(parent);

  expect((await readdir(parent)).sort()).toEqual([...kept].sort());
});

it("points this process and its children at the run folder, then puts it back", async () => {
  const parent = await temporary();
  const before = tmpdir();
  const release = await useRunFolder(parent);
  try {
    const child = execFileSync(
      process.execPath,
      ["-p", "require('node:os').tmpdir()"],
      { encoding: "utf8" },
    ).trim();
    expect(child).toBe(tmpdir());
    expect(child.startsWith(join(parent, `zbtest-${process.pid}-`))).toBe(true);
  } finally {
    await release();
  }
  expect(tmpdir()).toBe(before);
  expect(await readdir(parent)).toEqual([]);
});
