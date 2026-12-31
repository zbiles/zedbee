import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { resolveGitRepositoryRoot } from "../../../../src/core/git/repository-root.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { dependencies, terminal } from "./command-fixture.js";

async function failure(
  root: string,
  options: { yes?: boolean; hook?: "none" | "raw" | "tracked" } = {},
): Promise<string> {
  const io = terminal(false);
  const exitCode = await executeInitCommand(
    {
      cwd: root,
      profile: "recommended",
      hook: "none",
      yes: true,
      format: "text",
      color: false,
      animations: false,
      ...options,
    },
    io,
    { ...dependencies(root), resolveRepositoryRoot: resolveGitRepositoryRoot },
  );
  expect(exitCode).toBe(2);
  return io.stderr.join("");
}

describe("setup failures say what went wrong", () => {
  it("outside a Git repository", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "zedbee-nogit-")));
    expect(await failure(root)).toContain("Git could not open a repository");
  });

  it("names a package.json that is not valid JSON", async () => {
    const repo = await createGitRepository();
    await repo.write("package.json", "{bad");
    expect(await failure(repo.root)).toContain("package.json");
  });

  it.each([true, false])(
    "names a misspelled check in the configuration (--yes: %s)",
    async (yes) => {
      const repo = await createGitRepository();
      await repo.write("package.json", '{"name":"fixture"}');
      await repo.write(
        ".zedbeerc.jsonc",
        '{"schemaVersion":2,"checks":{"lnt":"error"}}',
      );
      const message = await failure(repo.root, { yes });
      expect(message).toContain("(checks.lnt)");
      expect(message).not.toContain("unrecognized_keys");
    },
  );

  it("says which setting stops a local hook", async () => {
    const repo = await createGitRepository();
    await repo.write("package.json", '{"name":"fixture"}');
    await repo.git(["config", "core.hooksPath", ".githooks"]);
    expect(await failure(repo.root, { hook: "raw" })).toContain(
      "core.hooksPath",
    );
  });

  it("explains a rollback", async () => {
    const repo = await createGitRepository();
    await repo.write("package.json", '{"name":"fixture"}');
    await writeFile(join(repo.root, ".git/config.lock"), "");
    const message = await failure(repo.root, { hook: "tracked" });
    expect(message).toContain("was rolled back");
    expect(message).toContain("config.lock");
    expect(await repo.read("package.json")).toBe('{"name":"fixture"}');
  });
});
