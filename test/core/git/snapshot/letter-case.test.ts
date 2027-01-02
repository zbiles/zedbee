import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { GitClient } from "../../../../src/core/git/client.js";
import { buildSnapshotPair } from "../../../../src/core/git/snapshot/build.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const ignoresLetterCase = existsSync(realpathSync(tmpdir()).toUpperCase());

/** Tracks files without checking them out, as on a disk that can hold them. */
async function repositoryTracking(files: Readonly<Record<string, string>>) {
  const repository = await createGitRepository();
  for (const [path, contents] of Object.entries(files)) {
    await repository.write("blob.txt", contents);
    const { stdout: id } = await repository.git([
      "hash-object",
      "-w",
      "blob.txt",
    ]);
    await repository.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${id},${path}`,
    ]);
  }
  return repository;
}

describe.runIf(ignoresLetterCase)("on a disk that ignores letter case", () => {
  it.each([
    ["README.md", "readme.md", "README.md", "readme.md"],
    ["lib/Button/x.ts", "lib/button/y.ts", "lib/Button", "lib/button"],
  ])(
    "names the clash between %s and %s",
    async (first, second, otherPath, path) => {
      const repository = await repositoryTracking({
        [first]: "one\n",
        "other.ts": "other\n",
        [second]: "two\n",
      });

      await expect(
        buildSnapshotPair(repository.root, new GitClient(repository.root)),
      ).rejects.toMatchObject({
        name: "SnapshotNameClashError",
        path,
        otherPath,
      });
    },
  );
});
