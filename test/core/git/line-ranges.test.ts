import { expect, it } from "vitest";
import { GitClient } from "../../../src/core/git/client.js";
import {
  addCommitLineRanges,
  addStagedLineRanges,
} from "../../../src/core/git/line-ranges.js";
import {
  discoverCommitChangeSet,
  discoverStagedChangeSet,
} from "../../../src/core/git/read-change-set.js";
import { createGitRepository } from "../../helpers/git-repository.js";

const LINES = Array.from({ length: 40 }, (_, i) => `const value${i} = ${i};\n`);

/** One file moves while a new file, sharing its old name, starts as a copy. */
async function movedBesideCopy() {
  const repository = await createGitRepository();
  await repository.write("a/index.ts", LINES.join(""));
  await repository.write("old/index.ts", "export const unrelated = true;\n");
  await repository.commitAll("base");
  const base = (await repository.git(["rev-parse", "HEAD"])).stdout;
  await repository.git(["mv", "a/index.ts", "main.ts"]);
  await repository.git(["rm", "old/index.ts"]);
  await repository.write("main.ts", `${LINES.join("")}moved();\n`);
  await repository.write(
    "c/index.ts",
    `${LINES.join("")}${"copied();\n".repeat(4)}`,
  );
  await repository.git(["add", "--all"]);
  return { repository, base, git: new GitClient(repository.root) };
}

const EXPECTED = [
  {
    path: "c/index.ts",
    status: "added",
    addedRanges: [{ start: 1, end: 44 }],
  },
  {
    path: "main.ts",
    previousPath: "a/index.ts",
    status: "renamed",
    addedRanges: [{ start: 41, end: 41 }],
  },
  { path: "old/index.ts", status: "deleted", addedRanges: [] },
];

it("keeps staged lines with the files they were recorded for", async () => {
  const { git } = await movedBesideCopy();

  const changes = await addStagedLineRanges(
    git,
    await discoverStagedChangeSet(git),
    new Set(),
  );

  expect([...changes.files.values()]).toEqual(EXPECTED);
});

it("keeps committed lines with the files they were recorded for", async () => {
  const { repository, base, git } = await movedBesideCopy();
  await repository.git(["commit", "-m", "target"]);
  const target = (await repository.git(["rev-parse", "HEAD"])).stdout;

  const changes = await addCommitLineRanges(
    git,
    await discoverCommitChangeSet(git, base, target),
    new Set(),
    { baselineCommit: base, targetCommit: target },
  );

  expect([...changes.files.values()]).toEqual(EXPECTED);
});

it.each(["\r", "\u2028", "\u2029"])(
  "reads a file whose text has a patch heading after %j",
  async (separator) => {
    const repository = await createGitRepository();
    await repository.write("log.txt", "first\n");
    await repository.commitAll("base");
    await repository.write(
      "log.txt",
      `first\nsaved${separator}diff --git a/x b/x\n`,
    );
    await repository.git(["add", "--all"]);
    const git = new GitClient(repository.root);

    const changes = await addStagedLineRanges(
      git,
      await discoverStagedChangeSet(git),
      new Set(),
    );

    expect(changes.files.get("log.txt")?.addedRanges).toEqual([
      { start: 2, end: 2 },
    ]);
  },
);
