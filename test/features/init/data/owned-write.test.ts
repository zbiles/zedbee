import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  atomicReplace,
  createParentFolders,
  removeOwned,
} from "#src/features/init/data/owned-write.js";
import { createInspectionFixture } from "#test/core/project/fixture.js";

async function folder() {
  const root = await realpath((await createInspectionFixture()).root);
  return { root, at: (path: string) => join(root, path) };
}

describe("undoing created folders", () => {
  it("removes every folder it created and no other", async () => {
    const { at } = await folder();
    await mkdir(at("kept"));
    const undo = await createParentFolders(at("kept/a/b/file"));
    await undo();
    expect(await readdir(at("."))).toContain("kept");
    expect(await readdir(at("kept"))).toEqual([]);
  });

  it("leaves a folder that something else has started to use", async () => {
    const { at } = await folder();
    const undo = await createParentFolders(at("a/b/file"));
    await writeFile(at("a/mine"), "mine\n");
    await undo();
    expect(await readdir(at("a"))).toEqual(["mine"]);
  });

  it.skipIf(process.platform === "win32")(
    "reports a folder it could not remove",
    async () => {
      const { at } = await folder();
      const undo = await createParentFolders(at("a/b/file"));
      await chmod(at("a"), 0o500);
      try {
        await expect(undo()).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        await chmod(at("a"), 0o700);
      }
    },
  );
});

describe("replacing a file", () => {
  it("keeps an edit of the same length made after the write", async () => {
    const { at } = await folder();
    const written = await atomicReplace(at("file"), "ours\n", 0o644);
    await writeFile(at("file"), "mine\n");
    await expect(removeOwned(at("file"), written)).rejects.toThrow();
    expect(await readFile(at("file"), "utf8")).toBe("mine\n");
  });

  it("refuses a folder that is a link", async () => {
    const { at } = await folder();
    await mkdir(at("real"));
    await symlink(at("real"), at("link"));
    await expect(atomicReplace(at("link/file"), "x\n", 0o644)).rejects.toThrow(
      /unsafe initialization target/u,
    );
    expect(await readdir(at("real"))).toEqual([]);
  });

  it("leaves no temporary file when it fails", async () => {
    const { at } = await folder();
    await mkdir(at("folder/taken"), { recursive: true });
    await expect(
      atomicReplace(at("folder/taken"), "x\n", 0o644),
    ).rejects.toThrow();
    expect(await readdir(at("folder"))).toEqual(["taken"]);
  });
});
