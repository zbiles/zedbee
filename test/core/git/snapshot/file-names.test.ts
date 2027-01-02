import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { GitClient } from "#src/core/git/client.js";
import {
  buildCommitSnapshotPair,
  buildSnapshotPair,
} from "#src/core/git/snapshot/build.js";
import { createGitRepository } from "#test/helpers/git-repository.js";

/** Tracks a file whose name was saved as Latin-1, as older systems did. */
async function repositoryWithLatinName() {
  const repository = await createGitRepository();
  await repository.write("other.ts", "export {};\n");
  await repository.commitAll("base");
  const { stdout: id } = await repository.git(["rev-parse", "HEAD:other.ts"]);
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: repository.root,
    input: Buffer.from(`100644 ${id.trim()}\tdocs/caf\u00e9.txt\n`, "latin1"),
  });
  return repository;
}

const unreadableName = {
  name: "SnapshotFileNameError",
  code: "INVALID_INDEX_PATH",
  path: "docs/caf\uFFFD.txt",
};

it("names a staged file whose name is not valid UTF-8", async () => {
  const { root } = await repositoryWithLatinName();
  await expect(
    buildSnapshotPair(root, new GitClient(root)),
  ).rejects.toMatchObject(unreadableName);
});

it("names a committed file whose name is not valid UTF-8", async () => {
  const repository = await repositoryWithLatinName();
  await repository.git(["commit", "-qm", "old name"]);
  await expect(
    buildCommitSnapshotPair(repository.root, new GitClient(repository.root), {
      baselineCommit: "HEAD~1",
      targetCommit: "HEAD",
    }),
  ).rejects.toMatchObject(unreadableName);
});
