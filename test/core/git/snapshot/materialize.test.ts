import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { GitClient } from "../../../../src/core/git/client.js";
import type { GitBlobVisitor } from "../../../../src/core/git/snapshot/batch-object-stream.js";
import type { SnapshotEntry } from "../../../../src/core/git/snapshot/entries.js";
import { materializeEntries } from "../../../../src/core/git/snapshot/materialize.js";

const OBJECT_ID = "a".repeat(40);

/** Git serving the same small blob, running `before` ahead of each one. */
function gitServing(before: (index: number) => Promise<void>): GitClient {
  return {
    async streamBlobs(objectIds: readonly string[], visit: GitBlobVisitor) {
      for (const [index, objectId] of objectIds.entries()) {
        await before(index);
        const bytes = Buffer.from("value");
        await visit({
          objectId,
          size: bytes.length,
          chunks: (async function* () {
            yield bytes;
          })(),
        });
      }
    },
  } as unknown as GitClient;
}

function entry(
  path: string,
  mode: SnapshotEntry["mode"] = "100644",
): SnapshotEntry {
  return { path, mode, objectId: OBJECT_ID };
}

async function folders(): Promise<{ destination: string; outside: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zedbee-write-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, "destination");
  const outside = join(root, "outside");
  await mkdir(destination);
  await mkdir(outside);
  return { destination, outside };
}

describe("writing snapshot files", () => {
  it("writes files that share and nest folders", async () => {
    const { destination } = await folders();
    const paths = ["a/one.ts", "a/two.ts", "a/b/c/three.ts", "four.ts"];
    await materializeEntries(
      gitServing(async () => undefined),
      paths.map((path) => entry(path)),
      destination,
    );
    for (const path of paths)
      await expect(readFile(join(destination, path), "utf8")).resolves.toBe(
        "value",
      );
  });

  it.runIf(process.platform !== "win32")(
    "refuses a folder that is already a link",
    async () => {
      const { destination, outside } = await folders();
      await symlink(outside, join(destination, "a"));
      await expect(
        materializeEntries(
          gitServing(async () => undefined),
          [entry("a/one.ts")],
          destination,
        ),
      ).rejects.toMatchObject({ code: "INVALID_TEMP_PATH" });
      await expect(readFile(join(outside, "one.ts"))).rejects.toThrow();
    },
  );

  it.runIf(process.platform !== "win32").each(["100644", "120000"] as const)(
    "refuses a folder swapped for a link between files (mode %s)",
    async (mode) => {
      const { destination, outside } = await folders();
      const git = gitServing(async (index) => {
        if (index !== 1) return;
        await rename(join(destination, "a"), join(destination, "moved"));
        await symlink(outside, join(destination, "a"));
      });
      await expect(
        materializeEntries(
          git,
          [entry("a/one.ts"), entry("a/two.ts", mode)],
          destination,
        ),
      ).rejects.toMatchObject({ code: "INVALID_TEMP_PATH" });
    },
  );
});
