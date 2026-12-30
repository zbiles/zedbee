import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { GitCommandError } from "../../../src/core/git/errors.js";
import { resolveGitRepositoryRoot } from "../../../src/core/git/repository-root.js";
import { createGitRepository } from "../../helpers/git-repository.js";

it("finds the checkout's top-level folder from a nested folder", async () => {
  const repository = await createGitRepository();
  const nested = join(repository.root, "packages", "app");
  await mkdir(nested, { recursive: true });
  expect(await realpath(await resolveGitRepositoryRoot(nested))).toBe(
    await realpath(repository.root),
  );
});

it("rejects a folder outside any checkout", async () => {
  await expect(resolveGitRepositoryRoot("/")).rejects.toThrow(GitCommandError);
});
