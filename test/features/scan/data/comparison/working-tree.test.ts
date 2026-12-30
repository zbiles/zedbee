import { chmod, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { GitClient } from "../../../../../src/core/git/client.js";
import { readStagedChangeSet } from "../../../../../src/core/git/read-change-set.js";
import {
  captureWorkingTreeComparison,
  WorkingTreeCaptureError,
} from "../../../../../src/features/scan/data/comparison/working-tree.js";
import { createGitRepository } from "../../../../helpers/git-repository.js";

afterEach(() => vi.unstubAllEnvs());

async function gitState(root: string) {
  const index = join(root, ".git/index");
  const objects = await readdir(join(root, ".git/objects"), {
    recursive: true,
  });
  return {
    index: await readFile(index),
    modified: (await stat(index)).mtimeMs,
    objects: objects.sort(),
  };
}

async function capture(root: string) {
  const git = new GitClient(root);
  const selected = await captureWorkingTreeComparison(git);
  onTestFinished(() => selected.cleanup());
  const bound = selected.bind(git);
  const changes = await readStagedChangeSet(bound);
  return {
    selected,
    bound,
    statuses: Object.fromEntries(
      [...changes.files.values()].map((file) => [file.path, file.status]),
    ),
    content: async (path: string) =>
      (await bound.run(["show", `:${path}`])).stdout,
  };
}

describe("working-tree comparison", () => {
  it("captures every current edit and leaves the index and objects alone", async () => {
    const repo = await createGitRepository();
    await repo.write(".gitignore", "ignored.ts\n");
    await repo.write("partial.ts", "export const value = 1;\n");
    await repo.write("unstaged.ts", "export const value = 1;\n");
    await repo.write("removed.ts", "export const value = 1;\n");
    await repo.commitAll("baseline");
    await repo.write("partial.ts", "export const value = 2;\n");
    await execa("git", ["add", "partial.ts"], { cwd: repo.root });
    await repo.write("partial.ts", "export const value = 3;\n");
    await repo.write("unstaged.ts", "export const value = 4;\n");
    await repo.write("odd [name]\n.ts", "export const value = 5;\n");
    await repo.write("ignored.ts", "export const value = 6;\n");
    await rm(join(repo.root, "removed.ts"));
    const before = await gitState(repo.root);

    const working = await capture(repo.root);

    expect(working.statuses).toEqual({
      "odd [name]\n.ts": "added",
      "partial.ts": "modified",
      "removed.ts": "deleted",
      "unstaged.ts": "modified",
    });
    expect(await working.content("partial.ts")).toBe("export const value = 3;");
    expect(await gitState(repo.root)).toEqual(before);
  });

  it("keeps later working edits out of a captured comparison", async () => {
    const repo = await createGitRepository();
    await repo.write("value.ts", "first\n");
    const working = await capture(repo.root);
    await repo.write("value.ts", "second\n");
    expect(await working.content("value.ts")).toBe("first");
  });

  it("sees a same-size edit made in the same second as staging", async () => {
    const repo = await createGitRepository();
    for (let value = 1; value < 5; value += 1) {
      await repo.write("value.ts", `${value}\n`);
      await execa("git", ["add", "value.ts"], { cwd: repo.root });
      await repo.write("value.ts", `${value + 1}\n`);
      const working = await capture(repo.root);
      expect(await working.content("value.ts")).toBe(String(value + 1));
    }
  });

  it("leaves nested repositories out", async () => {
    const repo = await createGitRepository();
    await repo.write("value.ts", "value\n");
    await mkdir(join(repo.root, "nested"));
    await execa("git", ["init"], { cwd: join(repo.root, "nested") });
    await repo.write("nested/inner.ts", "inner\n");
    expect((await capture(repo.root)).statuses).toEqual({
      "value.ts": "added",
    });
  });

  it("keeps conflicted entries conflicted", async () => {
    const repo = await createGitRepository();
    await repo.write("value.ts", "base\n");
    await repo.commitAll("baseline");
    const git = (...args: string[]) =>
      execa("git", args, { cwd: repo.root, reject: false });
    await git("checkout", "-b", "other");
    await repo.write("value.ts", "other\n");
    await repo.commitAll("other");
    await git("checkout", "-");
    await repo.write("value.ts", "ours\n");
    await repo.commitAll("ours");
    await git("merge", "other");
    const selected = await captureWorkingTreeComparison(
      new GitClient(repo.root),
    );
    onTestFinished(() => selected.cleanup());
    const unmerged = await selected
      .bind(new GitClient(repo.root))
      .run(["ls-files", "--unmerged"]);
    expect(unmerged.stdout).toContain("value.ts");
  });

  it.skipIf(process.platform === "win32")(
    "does not run the repository's index hooks",
    async () => {
      const repo = await createGitRepository();
      await repo.write("value.ts", "value\n");
      const hook = join(repo.root, ".git/hooks/post-index-change");
      await repo.write(
        ".git/hooks/post-index-change",
        "#!/bin/sh\ntouch ran\n",
      );
      await chmod(hook, 0o755);
      await capture(repo.root);
      await expect(stat(join(repo.root, "ran"))).rejects.toThrow();
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports an unreadable file instead of skipping it",
    async () => {
      const repo = await createGitRepository();
      await repo.write("secret.ts", "value\n");
      await chmod(join(repo.root, "secret.ts"), 0o000);
      await expect(
        captureWorkingTreeComparison(new GitClient(repo.root)),
      ).rejects.toBeInstanceOf(WorkingTreeCaptureError);
    },
  );
});
