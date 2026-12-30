import { execa } from "execa";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { installWorktreePackages } from "../../src/checkout/worktree-packages.mjs";
import { updateHuskyHook } from "../../src/hooks/managers/husky.js";
import { updateRawGitHook } from "../../src/hooks/managers/raw-git.js";
import { resolveHookCommand } from "../../src/hooks/command.js";
import { createGitRepository } from "../helpers/git-repository.js";

const STARTER = fileURLToPath(new URL("../../src/checkout", import.meta.url));

const CLI = `exports.main = async () => {
  console.log("scanned " + process.argv.slice(2).join(" "));
  return Number(process.env.SCAN_EXIT ?? 0);
};
`;

const env = { ...process.env, CI: undefined };
const worktrees: string[] = [];

afterEach(async () => {
  await Promise.all(
    worktrees.splice(0).map((path) => rm(path, { recursive: true })),
  );
});

/** A repository whose main checkout really installed a stand-in Swarm. */
async function installedRepository(folder = ".") {
  const repo = await createGitRepository();
  const at = (path: string) => (folder === "." ? path : `${folder}/${path}`);
  await repo.write(".gitignore", "node_modules\n");
  await repo.write(
    at("swarm/package.json"),
    JSON.stringify({
      name: "zedbee",
      version: "1.0.0",
      bin: { zedbee: "dist/cli.js" },
    }),
  );
  await repo.write(at("swarm/dist/cli.js"), CLI);
  await cp(STARTER, join(repo.root, at("swarm/dist/checkout")), {
    recursive: true,
  });
  await repo.write(
    at("package.json"),
    JSON.stringify({
      name: "consumer",
      version: "1.0.0",
      private: true,
      devDependencies: { zedbee: "file:./swarm" },
    }),
  );
  await execa("npm", ["install", "--offline", "--no-audit", "--no-fund"], {
    cwd: join(repo.root, folder),
  });
  await repo.git(["add", "--all"]);
  await repo.git(["commit", "-m", "install"]);
  return repo;
}

async function addWorktree(
  repo: Awaited<ReturnType<typeof createGitRepository>>,
) {
  const path = `${repo.root}-worktree-${worktrees.length}`;
  await repo.git(["worktree", "add", "-b", `work-${worktrees.length}`, path]);
  worktrees.push(path);
  return path;
}

async function commitIn(worktree: string, extra: Record<string, string> = {}) {
  await writeFile(join(worktree, "change.txt"), "change\n");
  await execa("git", ["add", "change.txt"], { cwd: worktree });
  return execa("git", ["commit", "-m", "change"], {
    cwd: worktree,
    env: { ...env, ...extra },
    extendEnv: false,
    reject: false,
  });
}

describe("installWorktreePackages", () => {
  it("installs what the main checkout has, once", async () => {
    const repo = await installedRepository("web app's");
    const worktree = await addWorktree(repo);
    const reports: string[] = [];
    const run = () =>
      installWorktreePackages(join(worktree, "web app's"), {
        env,
        report: (message) => reports.push(message),
      });

    await expect(run()).resolves.toEqual(["web app's"]);
    await expect(
      readFile(
        join(worktree, "web app's/node_modules/zedbee/package.json"),
        "utf8",
      ),
    ).resolves.toContain("zedbee");
    expect(reports[0]).toContain("web app's");
    await expect(run()).resolves.toEqual([]);
    expect(reports).toHaveLength(2);
  });

  it("lets a second command wait for the first instead of installing twice", async () => {
    const worktree = await addWorktree(await installedRepository());
    const results = await Promise.all([
      installWorktreePackages(worktree, { env }),
      installWorktreePackages(worktree, { env }),
    ]);
    expect(results.flat()).toEqual(["."]);
  });

  it("leaves main checkouts, CI, opted-out runs and uninstalled siblings alone", async () => {
    const repo = await installedRepository();
    const worktree = await addWorktree(repo);
    const skipped = [
      installWorktreePackages(worktree, { env: { ...env, CI: "true" } }),
      installWorktreePackages(worktree, {
        env: { ...env, ZEDBEE_WORKTREE_INSTALL: "off" },
      }),
    ];
    await expect(Promise.all(skipped)).resolves.toEqual([[], []]);
    await rm(join(repo.root, "node_modules"), { recursive: true });
    await expect(installWorktreePackages(repo.root, { env })).resolves.toEqual(
      [],
    );
    await expect(installWorktreePackages(worktree, { env })).resolves.toEqual(
      [],
    );
  });

  it("explains a failed install and finishes it on the next run", async () => {
    const worktree = await addWorktree(await installedRepository());
    const lock = join(worktree, "package-lock.json");
    const contents = await readFile(lock, "utf8");
    await writeFile(lock, "{}\n");
    await expect(installWorktreePackages(worktree, { env })).rejects.toThrow(
      /Run "npm ci .*" in \./u,
    );
    // npm can leave a partial folder behind, which must not count as installed.
    await mkdir(join(worktree, "node_modules"), { recursive: true });
    await writeFile(lock, contents);
    await expect(installWorktreePackages(worktree, { env })).resolves.toEqual([
      ".",
    ]);
  });
});

describe("the first commit in a new worktree", () => {
  it.each(["raw", "husky"] as const)(
    "installs packages before other %s hook commands, then scans",
    async (kind) => {
      const repo = await installedRepository("web");
      const command = await resolveHookCommand(repo.root);
      const update = kind === "raw" ? updateRawGitHook : updateHuskyHook;
      const hook = join(repo.root, ".git/hooks/pre-commit");
      await writeFile(
        hook,
        update("#!/bin/sh\ntest -d web/node_modules && echo linted\n", command),
      );
      await chmod(hook, 0o755);
      const worktree = await addWorktree(repo);

      const first = await commitIn(worktree);
      expect(first.exitCode, first.stderr).toBe(0);
      expect(first.stderr).toMatch(
        /Swarm is installing[^]*Packages installed[^]*linted[^]*scanned scan --hook-invocation/u,
      );
      const second = await commitIn(worktree, { SCAN_EXIT: "1" });
      expect(second.stderr).not.toContain("installing");
    },
  );

  it("blocks the commit when the scan does", async () => {
    const repo = await installedRepository();
    const hook = join(repo.root, ".git/hooks/pre-commit");
    await writeFile(
      hook,
      updateRawGitHook(null, await resolveHookCommand(repo.root)),
    );
    await chmod(hook, 0o755);
    const worktree = await addWorktree(repo);
    expect((await commitIn(worktree, { SCAN_EXIT: "1" })).exitCode).toBe(1);
  });
});
