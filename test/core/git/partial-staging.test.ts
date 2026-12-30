import { expect, it } from "vitest";
import { GitClient } from "../../../src/core/git/client.js";
import { readStagedChangeSet } from "../../../src/core/git/read-change-set.js";
import { readPartlyStagedPaths } from "../../../src/core/git/partial-staging.js";
import { createGitRepository } from "../../helpers/git-repository.js";

it("detects staged paths changed in the worktree, including restored deletions and unusual names", async () => {
  const repo = await createGitRepository();
  const odd = "odd\nname.ts";
  await repo.write(odd, "old\n");
  await repo.write("removed.ts", "old\n");
  await repo.write("fully.ts", "old\n");
  await repo.write("unstaged-only.ts", "old\n");
  await repo.commitAll("base");
  await repo.write(odd, "staged\n");
  await repo.write("fully.ts", "staged\n");
  await repo.git(["rm", "removed.ts"]);
  await repo.git(["add", "--", odd, "fully.ts"]);
  await repo.write(odd, "unstaged\n");
  await repo.write("unstaged-only.ts", "unstaged\n");
  await repo.write("removed.ts", "restored\n");
  const git = new GitClient(repo.root);
  const changes = await readStagedChangeSet(git);
  expect(await readPartlyStagedPaths(git, changes)).toEqual([
    odd,
    "removed.ts",
  ]);
});

it("checks renamed paths literally without including unrelated edits", async () => {
  const repo = await createGitRepository();
  await repo.write("old.ts", "old\n");
  await repo.write("unrelated.ts", "old\n");
  await repo.commitAll("base");
  await repo.git(["mv", "old.ts", ":(glob)renamed.ts"]);
  await repo.write(":(glob)renamed.ts", "worktree\n");
  await repo.write("unrelated.ts", "worktree\n");
  const git = new GitClient(repo.root);
  expect(
    await readPartlyStagedPaths(git, await readStagedChangeSet(git)),
  ).toEqual([":(glob)renamed.ts"]);
});

it("keeps other paths when a staged deletion has a non-directory ancestor", async () => {
  const repo = await createGitRepository();
  await repo.write("dir/deleted.ts", "old\n");
  await repo.write("other.ts", "old\n");
  await repo.commitAll("base");
  await repo.git(["rm", "dir/deleted.ts"]);
  await repo.write("other.ts", "staged\n");
  await repo.git(["add", "other.ts"]);
  await repo.write("other.ts", "unstaged\n");
  await repo.write("dir", "replacement\n");
  const git = new GitClient(repo.root);
  expect(
    await readPartlyStagedPaths(git, await readStagedChangeSet(git)),
  ).toEqual(["other.ts"]);
});

it("ignores mtime-only changes against a captured index without writing it", async () => {
  const { utimes, readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { captureSelectedIndexComparison } =
    await import("../../../src/core/git/comparison/selected.js");
  const repo = await createGitRepository();
  await repo.write("same.ts", "old\n");
  await repo.write("changed.ts", "old\n");
  await repo.commitAll("base");
  await repo.write("same.ts", "staged\n");
  await repo.write("changed.ts", "staged\n");
  await repo.git(["add", "same.ts", "changed.ts"]);
  const git = new GitClient(repo.root);
  const selected = await captureSelectedIndexComparison(git);
  try {
    const bound = selected.bind(git);
    const indexPath = bound.selectedComparison!.indexPath;
    const changes = await readStagedChangeSet(bound);
    const indexBefore = await readFile(indexPath);
    await utimes(
      join(repo.root, "same.ts"),
      new Date(1_000_000_000),
      new Date(1_000_000_000),
    );
    await repo.write("changed.ts", "unstaged\n");
    expect(await readPartlyStagedPaths(bound, changes)).toEqual(["changed.ts"]);
    expect(await readFile(indexPath)).toEqual(indexBefore);
  } finally {
    await selected.cleanup();
  }
});
