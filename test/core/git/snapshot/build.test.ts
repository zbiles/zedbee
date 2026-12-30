import {
  access,
  chmod,
  lstat,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { GitClient } from "../../../../src/core/git/client.js";
import {
  buildCommitSnapshotPair,
  buildSnapshotPairOptimized,
} from "../../../../src/core/git/snapshot/build.js";
import { buildSnapshotPairSerial as buildSnapshotPair } from "../../../helpers/serial-snapshot-build.js";
import { countSnapshotFileLines } from "../../../../src/core/git/snapshot/count-lines.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resetSnapshotFilesystem } from "./filesystem-mock.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { pathExists } from "./build-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) =>
  (await import("./filesystem-mock.js")).mockSnapshotFilesystem(importOriginal),
);

afterEach(resetSnapshotFilesystem);

describe.each([
  ["serial", buildSnapshotPair],
  ["optimized", buildSnapshotPairOptimized],
] as const)("buildSnapshotPair (%s)", (_mode, buildSnapshotPair) => {
  it.skipIf(process.platform === "win32")(
    "preserves a valid literal backslash in a POSIX filename",
    async () => {
      const repo = await createGitRepository();
      await repo.write("a\\b.ts", "export const value = 1;\n");
      await repo.commitAll("valid POSIX filename");
      const pair = await buildSnapshotPair(repo.root, new GitClient(repo.root));
      onTestFinished(pair.cleanup);
      expect(await readFile(join(pair.targetDir, "a\\b.ts"), "utf8")).toBe(
        "export const value = 1;\n",
      );
    },
  );

  it("requires a target reference in snapshot pairs", () => {
    type RequiredTargetReference = SnapshotPair extends {
      targetRef: string;
    }
      ? true
      : false;
    const targetReferenceIsRequired: RequiredTargetReference = true;

    expect(targetReferenceIsRequired).toBe(true);
  });

  it("materializes HEAD and the index without observing later working-tree edits", async () => {
    const repository = await createGitRepository();
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("initial");

    await repository.write("src/value.ts", "export const value = 2;\n");
    await repository.git(["add", "--", "src/value.ts"]);
    await repository.write("src/value.ts", "export const value = 3;\n");

    const beforeStatus = await repository.git([
      "status",
      "--porcelain=v1",
      "-z",
    ]);
    const beforeIndex = await readFile(join(repository.root, ".git", "index"));
    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(
      await readFile(join(snapshots.baselineDir, "src/value.ts"), "utf8"),
    ).toBe("export const value = 1;\n");
    expect(
      await readFile(join(snapshots.targetDir, "src/value.ts"), "utf8"),
    ).toBe("export const value = 2;\n");
    expect(await repository.read("src/value.ts")).toBe(
      "export const value = 3;\n",
    );

    await snapshots.cleanup();
    const afterStatus = await repository.git([
      "status",
      "--porcelain=v1",
      "-z",
    ]);
    const afterIndex = await readFile(join(repository.root, ".git", "index"));
    expect(afterStatus.stdout).toBe(beforeStatus.stdout);
    expect(afterIndex).toEqual(beforeIndex);
  });

  it("writes exact index and commit blob bytes without EOL conversion", async () => {
    const repository = await createGitRepository();
    const expectedText = Buffer.from("line one\nline two\n", "utf8");
    const expectedBinary = Buffer.from([0xc3, 0x28, 0x00, 0xff, 0x0a]);
    await repository.write(".gitattributes", "*.txt text eol=crlf\n");
    await writeFile(join(repository.root, "value.txt"), expectedText);
    await writeFile(join(repository.root, "binary.dat"), expectedBinary);
    await repository.commitAll("exact blobs");
    const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const indexPair = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(indexPair.cleanup);
    const commitPair = await buildCommitSnapshotPair(
      repository.root,
      new GitClient(repository.root),
      { baselineCommit: commit, targetCommit: commit },
    );
    onTestFinished(commitPair.cleanup);

    expect(await readFile(join(indexPair.targetDir, "value.txt"))).toEqual(
      expectedText,
    );
    expect(await readFile(join(indexPair.targetDir, "binary.dat"))).toEqual(
      expectedBinary,
    );
    expect(await readFile(join(commitPair.targetDir, "value.txt"))).toEqual(
      expectedText,
    );
    expect(await readFile(join(commitPair.targetDir, "binary.dat"))).toEqual(
      expectedBinary,
    );
  });

  it.runIf(process.platform !== "win32").each(["smudge", "process"] as const)(
    "does not execute a configured %s filter while materializing selected blobs",
    async (filterKind) => {
      const repository = await createGitRepository();
      const expected = Buffer.from("exact filtered bytes\n", "utf8");
      await repository.write(".gitattributes", "*.dat filter=zedbee\n");
      await writeFile(join(repository.root, "filtered.dat"), expected);
      await repository.commitAll("filtered blob");
      const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;
      const sentinel = join(
        repository.root,
        `${filterKind.toUpperCase()}_FILTER_EXECUTED`,
      );
      const filter = join(repository.root, `${filterKind}-filter.sh`);
      await writeFile(
        filter,
        filterKind === "smudge"
          ? `#!/bin/sh\nprintf executed > ${JSON.stringify(sentinel)}\ncat\n`
          : `#!/bin/sh\nprintf executed > ${JSON.stringify(sentinel)}\nexit 1\n`,
      );
      await chmod(filter, 0o755);
      await repository.git(["config", `filter.zedbee.${filterKind}`, filter]);
      await repository.git(["config", "filter.zedbee.required", "true"]);

      const indexPair = await buildSnapshotPair(
        repository.root,
        new GitClient(repository.root),
      );
      onTestFinished(indexPair.cleanup);
      const commitPair = await buildCommitSnapshotPair(
        repository.root,
        new GitClient(repository.root),
        { baselineCommit: commit, targetCommit: commit },
      );
      onTestFinished(commitPair.cleanup);

      expect(await readFile(join(indexPair.targetDir, "filtered.dat"))).toEqual(
        expected,
      );
      expect(
        await readFile(join(commitPair.targetDir, "filtered.dat")),
      ).toEqual(expected);
      await expect(access(sentinel)).rejects.toThrow();
    },
  );

  it.runIf(process.platform !== "win32")(
    "keeps a configured LFS pointer exact without invoking LFS filters",
    async () => {
      const repository = await createGitRepository();
      const pointer = Buffer.from(
        "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 42\n",
        "utf8",
      );
      await repository.write(
        ".gitattributes",
        "*.lfs filter=lfs diff=lfs merge=lfs -text\n",
      );
      await writeFile(join(repository.root, "asset.lfs"), pointer);
      await repository.git(["add", "--", ".gitattributes"]);
      const pointerBlob = (
        await execa("git", ["hash-object", "-w", "--stdin"], {
          cwd: repository.root,
          input: pointer,
        })
      ).stdout;
      await repository.git([
        "update-index",
        "--add",
        "--cacheinfo",
        "100644",
        pointerBlob,
        "asset.lfs",
      ]);
      await repository.git(["commit", "--message", "LFS pointer"]);
      const commit = (await repository.git(["rev-parse", "HEAD"])).stdout;
      const sentinel = join(repository.root, "LFS_FILTER_EXECUTED");
      const filter = join(repository.root, "lfs-filter.sh");
      await writeFile(
        filter,
        `#!/bin/sh\nprintf executed > ${JSON.stringify(sentinel)}\nexit 1\n`,
      );
      await chmod(filter, 0o755);
      await repository.git(["config", "filter.lfs.process", filter]);
      await repository.git(["config", "filter.lfs.smudge", filter]);
      await repository.git(["config", "filter.lfs.required", "true"]);

      const pair = await buildCommitSnapshotPair(
        repository.root,
        new GitClient(repository.root),
        { baselineCommit: commit, targetCommit: commit },
      );
      onTestFinished(pair.cleanup);

      expect(await readFile(join(pair.targetDir, "asset.lfs"))).toEqual(
        pointer,
      );
      expect(pair.unsupportedEntries).toContainEqual({
        path: "asset.lfs",
        kind: "git-lfs-pointer",
      });
      await expect(access(sentinel)).rejects.toThrow();
    },
  );

  it("uses an empty baseline for an initial commit", async () => {
    const repository = await createGitRepository();
    await repository.write("new.ts", "export const created = true;\n");
    await repository.git(["add", "--", "new.ts"]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(snapshots.baselineRef).toBeNull();
    expect(await readdir(snapshots.baselineDir)).toEqual([]);
    expect(
      await readFile(join(snapshots.targetDir, "new.ts"), "utf8"),
    ).toContain("created = true");
  });

  it("represents additions, deletions, renames, modes, and paths with spaces", async () => {
    const repository = await createGitRepository();
    await repository.write("delete.ts", "export const removed = true;\n");
    await repository.write("rename-old.ts", "export const renamed = true;\n");
    await repository.write("script.sh", "#!/bin/sh\nexit 0\n");
    await repository.commitAll("initial shapes");

    await rm(join(repository.root, "delete.ts"));
    await repository.git(["mv", "rename-old.ts", "rename new.ts"]);
    await repository.write(
      "path with spaces.ts",
      "export const spaced = true;\n",
    );
    await chmod(join(repository.root, "script.sh"), 0o755);
    await repository.git(["add", "--all"]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(await pathExists(join(snapshots.baselineDir, "delete.ts"))).toBe(
      true,
    );
    expect(await pathExists(join(snapshots.targetDir, "delete.ts"))).toBe(
      false,
    );
    expect(await pathExists(join(snapshots.baselineDir, "rename-old.ts"))).toBe(
      true,
    );
    expect(await pathExists(join(snapshots.targetDir, "rename-old.ts"))).toBe(
      false,
    );
    expect(await pathExists(join(snapshots.targetDir, "rename new.ts"))).toBe(
      true,
    );
    expect(
      await pathExists(join(snapshots.targetDir, "path with spaces.ts")),
    ).toBe(true);
    if (process.platform !== "win32") {
      expect(
        (await lstat(join(snapshots.targetDir, "script.sh"))).mode & 0o111,
      ).not.toBe(0);
    }
  });

  it.runIf(process.platform !== "win32")(
    "preserves staged symbolic links",
    async () => {
      const repository = await createGitRepository();
      await repository.write("target.txt", "target\n");
      await symlink("target.txt", join(repository.root, "link.txt"));
      await repository.git(["add", "--", "target.txt", "link.txt"]);

      const snapshots = await buildSnapshotPair(
        repository.root,
        new GitClient(repository.root),
      );
      onTestFinished(snapshots.cleanup);

      expect(
        (await lstat(join(snapshots.targetDir, "link.txt"))).isSymbolicLink(),
      ).toBe(true);
      expect(
        await readFile(join(snapshots.targetDir, "link.txt"), "utf8"),
      ).toBe("target\n");
      expect(snapshots.baselineSymlinkPaths).toEqual([]);
      expect(snapshots.symlinkPaths).toEqual(["link.txt"]);
    },
  );

  it("removes intent-to-add placeholders from the target snapshot", async () => {
    const repository = await createGitRepository();
    await repository.write("intent.ts", "export const future = true;\n");
    await repository.git(["add", "--intent-to-add", "--", "intent.ts"]);

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);

    expect(await pathExists(join(snapshots.targetDir, "intent.ts"))).toBe(
      false,
    );
    expect(snapshots.unsupportedEntries).toEqual([]);
  });

  it("removes a deleted intent-to-add placeholder while preserving staged source", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("base");
    await repository.write("normal.ts", "export const staged = true;\n");
    await repository.write("intent.ts", "export const unstaged = true;\n");
    await repository.git(["add", "--", "normal.ts"]);
    await repository.git(["add", "--intent-to-add", "--", "intent.ts"]);
    await rm(join(repository.root, "intent.ts"));

    const snapshots = await buildSnapshotPair(
      repository.root,
      new GitClient(repository.root),
    );
    onTestFinished(snapshots.cleanup);
    const inspection = await inspectRepository(snapshots.targetDir);

    expect(await readFile(join(snapshots.targetDir, "normal.ts"), "utf8")).toBe(
      "export const staged = true;\n",
    );
    expect(await pathExists(join(snapshots.targetDir, "intent.ts"))).toBe(
      false,
    );
    expect(
      inspection.workspaces.flatMap(({ sourceFiles }) => sourceFiles),
    ).toEqual(["normal.ts"]);
    expect(snapshots.unsupportedEntries).toEqual([]);
  });
});

it.each(["\r", "\r\n", "\n", "\u2028", "\u2029"])(
  "attributes the final TypeScript diagnostic after a binary-to-text transition (%j)",
  async (separator) => {
    const repo = await createGitRepository();
    const { transpileModule } = await import("typescript");
    const { addWholeFileLineRanges } =
      await import("../../../../src/core/git/line-ranges.js");
    const { discoverStagedChangeSet } =
      await import("../../../../src/core/git/read-change-set.js");
    await writeFile(join(repo.root, "count.ts"), Buffer.alloc(128, 0));
    await repo.commitAll("binary baseline");
    // Split a CRLF or multibyte character across the reader's buffer boundary.
    const text =
      "//" +
      "x".repeat(65533) +
      separator +
      "const ok = 1;" +
      separator +
      "const =";
    await repo.write("count.ts", text);
    await repo.git(["add", "--", "count.ts"]);
    const git = new GitClient(repo.root);
    const pair = await buildSnapshotPair(repo.root, git);
    onTestFinished(pair.cleanup);
    expect(pair.baselineUnsupportedEntries).toContainEqual({
      path: "count.ts",
      kind: "binary",
    });
    const diagnostics =
      transpileModule(text, { reportDiagnostics: true }).diagnostics ?? [];
    const located = diagnostics.find(
      (item) => item.file && item.start !== undefined,
    )!;
    const line =
      located.file!.getLineAndCharacterOfPosition(located.start!).line + 1;
    expect(line).toBe(3);
    const count = await countSnapshotFileLines(pair.targetDir, "count.ts");
    const changes = addWholeFileLineRanges(
      await discoverStagedChangeSet(git),
      new Map([["count.ts", count!]]),
    );
    expect(changes.containsAddedLine("count.ts", line)).toBe(true);
  },
);
