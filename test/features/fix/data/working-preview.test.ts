import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  readFile,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GitClient } from "../../../../src/core/git/client.js";
import type { CheckFixCandidate } from "../../../../src/core/checks/contract/fix-candidate.js";
import {
  changedWorkingFiles,
  mapPreviewFiles,
  workingFilePreviews,
} from "../../../../src/features/fix/data/working-preview.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const signal = () => new AbortController().signal;

const candidate = (file: string): CheckFixCandidate => ({
  kind: "exact-file",
  checkId: "lint",
  file,
  baseSource: "x",
  edits: [],
});

const compare = () => Promise.resolve(new Set<string>());

describe("working-file preview capture", () => {
  it("does not construct edits for a working file containing malformed UTF-8", async () => {
    const repo = await createGitRepository();
    await repo.write("a.ts", "const x=1;\n");
    await repo.git(["add", "a.ts"]);
    const index = await readFile(join(repo.root, ".git/index"));
    const original = Buffer.concat([
      Buffer.from("const x=1; // "),
      Buffer.from([0xff]),
    ]);
    await writeFile(join(repo.root, "a.ts"), original);
    const result = await workingFilePreviews(repo.root, [candidate("a.ts")], {
      git: new GitClient(repo.root),
      signal: signal(),
      compare,
    });
    expect(result.files.size).toBe(0);
    expect(result.unreadable).toEqual(
      new Map([["a.ts", "The working file is not valid UTF-8."]]),
    );
    expect(await readFile(join(repo.root, "a.ts"))).toEqual(original);
    expect(await readFile(join(repo.root, ".git/index"))).toEqual(index);
  });

  it("retains BOMs and literal replacement characters in the raw-byte preview", async () => {
    const repo = await createGitRepository();
    const source = "\ufeff// 漢字😀\ufffd\n";
    await repo.write("a.ts", source);
    const result = await workingFilePreviews(repo.root, [candidate("a.ts")], {
      git: new GitClient(repo.root),
      signal: signal(),
      compare,
    });
    expect(result.files.get("a.ts")).toMatchObject({
      content: source,
      sha256: createHash("sha256").update(Buffer.from(source)).digest("hex"),
    });
  });

  it("ignores unrelated symlinks into excluded output directories", async () => {
    const repo = await createGitRepository();
    await repo.write("src/a.ts", "x");
    await repo.write("dist/generated/a.ts", "generated");
    await symlink("dist/generated", join(repo.root, "output"));
    const result = await workingFilePreviews(
      repo.root,
      [candidate("src/a.ts")],
      { git: new GitClient(repo.root), signal: signal(), compare },
    );
    expect([...result.files.keys()]).toEqual(["src/a.ts"]);
    expect(result.files.get("src/a.ts")?.content).toBe("x");
  });

  it("reports each unusable file and still reads the others", async () => {
    const repo = await createGitRepository();
    await repo.write("good.ts", "x");
    await repo.write("real/linked.ts", "x");
    await repo.write("folder.ts/inner.txt", "x");
    await symlink("good.ts", join(repo.root, "link.ts"));
    await symlink("nowhere", join(repo.root, "dangling.ts"));
    const files = [
      "good.ts",
      "gone.ts",
      "gone/deep.ts",
      "folder.ts",
      "link.ts",
      "dangling.ts",
    ];
    const result = await workingFilePreviews(repo.root, files.map(candidate), {
      git: new GitClient(repo.root),
      signal: signal(),
      compare,
    });
    expect([...result.files.keys()]).toEqual(["good.ts"]);
    expect(Object.fromEntries(result.unreadable)).toEqual({
      "gone.ts": "The working file is missing.",
      "gone/deep.ts": "The working file is missing.",
      "folder.ts": "The working file is not a regular file.",
      "link.ts": "The working file is not a regular file.",
      "dangling.ts": "The working file could not be read.",
    });
  });

  it("bounds concurrency and waits for all started tasks after failure", async () => {
    const files = Array.from({ length: 100 }, (_, index) => `${index}`);
    let active = 0;
    let maximum = 0;
    let started = 0;
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let returned = false;
    const result = mapPreviewFiles(files, signal(), async (file) => {
      started++;
      active++;
      maximum = Math.max(maximum, active);
      try {
        if (file === "0") throw new Error("fixture failure");
        await blocked;
        return file;
      } finally {
        active--;
      }
    }).finally(() => {
      returned = true;
    });
    const assertion = expect(result).rejects.toThrow("fixture failure");
    await Promise.resolve();
    await Promise.resolve();
    expect(maximum).toBeLessThanOrEqual(LIMITS.fixes.previewConcurrency);
    expect(returned).toBe(false);
    release();
    await assertion;
    expect(active).toBe(0);
    expect(started).toBe(LIMITS.fixes.previewConcurrency);
  });

  it("settles active reads and stops scheduling when cancelled", async () => {
    const controller = new AbortController();
    let completed = 0;
    const read = vi.fn(async () => {
      controller.abort();
      await Promise.resolve();
      completed++;
      return "read";
    });
    await expect(
      mapPreviewFiles(
        Array.from({ length: 100 }, (_, i) => `${i}`),
        controller.signal,
        read,
      ),
    ).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(1);
    expect(completed).toBe(1);
  });

  it("enforces per-file and aggregate byte budgets before loading source", async () => {
    const repo = await createGitRepository();
    await repo.write("large.ts", "");
    await truncate(join(repo.root, "large.ts"), LIMITS.fixes.fileBytes + 1);
    const large = await workingFilePreviews(
      repo.root,
      [candidate("large.ts")],
      { git: new GitClient(repo.root), signal: signal(), compare },
    );
    expect(large.unreadable).toEqual(
      new Map([["large.ts", "The working file is too large to fix."]]),
    );
    const count = LIMITS.fixes.previewBytes / LIMITS.fixes.fileBytes + 1;
    const files = Array.from(
      { length: count },
      (_, index) => `files/${index}.ts`,
    );
    for (const file of files) {
      await repo.write(file, "");
      await truncate(join(repo.root, file), LIMITS.fixes.fileBytes);
    }
    await expect(
      workingFilePreviews(repo.root, files.map(candidate), {
        git: new GitClient(repo.root),
        signal: signal(),
        compare,
      }),
    ).rejects.toThrow("source byte budget");
  });

  it("batches literal selected-index paths and streams each raw blob once", async () => {
    const objectId = "a".repeat(40);
    const run = vi.fn(async (args: readonly string[]) => ({
      stdout: args
        .slice(args.indexOf("--") + 1)
        .map((path) => `100644 ${objectId} 0\t${path.slice(10)}\0`)
        .join(""),
      stderr: "",
      exitCode: 0,
    }));
    const git = new GitClient("/unused", { runCommand: run });
    const stream = vi
      .spyOn(git, "streamBlobs")
      .mockImplementation(async (objects, visit) => {
        expect(objects).toEqual([objectId]);
        await visit({
          objectId,
          size: 4,
          chunks: (async function* () {
            yield Buffer.from("base");
          })(),
        });
      });
    const files = Array.from(
      { length: 1_000 },
      (_, index) => `src/${index}-long-file-name.ts`,
    );
    const sha256 = createHash("sha256").update("base").digest("hex");
    const previews = new Map(
      files.map(
        (path) =>
          [
            path,
            {
              path,
              content: "base",
              sha256,
              mode: 0o644,
              hasUnstagedChanges: false,
            },
          ] as const,
      ),
    );
    expect(await changedWorkingFiles(git, previews, signal())).toEqual(
      new Set(),
    );
    expect(run.mock.calls.length).toBeGreaterThan(1);
    expect(run.mock.calls.length).toBeLessThan(4);
    expect(stream).toHaveBeenCalledTimes(1);
    for (const [args] of run.mock.calls) {
      expect(args).toEqual(
        expect.arrayContaining(["ls-files", "--stage", "-z"]),
      );
      expect(args).not.toContain("diff");
      const paths = args.slice(args.indexOf("--") + 1);
      expect(paths.every((file) => file.startsWith(":(literal)"))).toBe(true);
    }
  });

  it("does not run a clean filter selected by working-tree attributes", async () => {
    const repo = await createGitRepository();
    await repo.write("a.ts", "base\n");
    await repo.commitAll("base");
    const index = join(repo.root, ".git", "captured-index");
    await copyFile(join(repo.root, ".git", "index"), index);
    const marker = join(repo.root, "clean-filter-ran");
    await repo.write(
      "clean.cjs",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');process.stdin.pipe(process.stdout);`,
    );
    await repo.git([
      "config",
      "filter.review.clean",
      `${process.execPath} ${join(repo.root, "clean.cjs")}`,
    ]);
    await repo.write(".gitattributes", "*.ts filter=review\n");
    await repo.write("a.ts", "working bytes\n");
    const git = new GitClient(repo.root).withSelectedIndex(
      index,
      "HEAD",
      "HEAD",
    );
    const previews = await workingFilePreviews(repo.root, [candidate("a.ts")], {
      git,
      signal: signal(),
    });
    expect(previews.files.get("a.ts")?.hasUnstagedChanges).toBe(true);
    await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    // Prove this fixture would execute even with the previous inert diff flags.
    await repo.git([
      "diff",
      "--no-textconv",
      "--no-ext-diff",
      "--name-only",
      "--",
      "a.ts",
    ]);
    expect((await lstat(marker)).isFile()).toBe(true);
  });

  it("compares the captured index and never runs an installed textconv driver", async () => {
    const repo = await createGitRepository();
    await repo.write("a.ts", "base\n");
    await repo.write(".gitattributes", "*.ts diff=probe\n");
    await repo.commitAll("base");
    const index = join(repo.root, ".git", "captured-index");
    await copyFile(join(repo.root, ".git", "index"), index);
    const marker = join(repo.root, "driver-ran");
    await repo.write(
      "converter.cjs",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');process.stdout.write('converted');`,
    );
    await repo.git([
      "config",
      "diff.probe.textconv",
      `${process.execPath} ${join(repo.root, "converter.cjs")}`,
    ]);
    await repo.write("a.ts", "later staged\n");
    await repo.git(["add", "a.ts"]);
    const git = new GitClient(repo.root).withSelectedIndex(
      index,
      "HEAD",
      "HEAD",
    );
    const captured = await workingFilePreviews(repo.root, [candidate("a.ts")], {
      git,
      signal: signal(),
    });
    expect(captured.files.get("a.ts")?.hasUnstagedChanges).toBe(true);
    const live = await workingFilePreviews(repo.root, [candidate("a.ts")], {
      git: new GitClient(repo.root),
      signal: signal(),
    });
    expect(live.files.get("a.ts")?.hasUnstagedChanges).toBe(false);
    await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("tells which files differ from the index, by content or by mode", async () => {
    const repo = await createGitRepository();
    for (const file of ["mode.ts", "same.ts", "twin-edited.ts", "twin.ts"])
      await repo.write(file, "same\n");
    await repo.git(["add", "--all"]);
    await repo.write("twin-edited.ts", "other\n");
    await chmod(join(repo.root, "mode.ts"), 0o755);
    const { files } = await workingFilePreviews(
      repo.root,
      ["mode.ts", "same.ts", "twin-edited.ts", "twin.ts"].map(candidate),
      { git: new GitClient(repo.root), signal: signal() },
    );
    const changed = [...files.values()]
      .filter((file) => file.hasUnstagedChanges)
      .map(({ path }) => path);
    expect(changed).toEqual(
      process.platform === "win32"
        ? ["twin-edited.ts"]
        : ["mode.ts", "twin-edited.ts"],
    );
  });

  it("refuses a file with a merge conflict", async () => {
    const git = new GitClient("/unused", {
      runCommand: () =>
        Promise.resolve({
          stdout: `100644 ${"a".repeat(40)} 2\ta.ts\0`,
          stderr: "",
          exitCode: 0,
        }),
    });
    const previews = new Map([
      ["a.ts", { path: "a.ts", content: "", sha256: "", mode: 0o644 }],
    ]);
    await expect(changedWorkingFiles(git, previews, signal())).rejects.toThrow(
      "selected-index file state",
    );
  });
});
