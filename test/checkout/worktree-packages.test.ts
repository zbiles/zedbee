import { execa } from "execa";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { installWorktreePackages } from "../../src/checkout/worktree-packages.mjs";
import { updateHuskyHook } from "../../src/features/hooks/domain/managers/husky.js";
import { updateRawGitHook } from "../../src/features/hooks/domain/managers/raw-git.js";
import { resolveHookCommand } from "../../src/features/hooks/domain/command.js";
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

async function gitDirectory(worktree: string): Promise<string> {
  const args = ["rev-parse", "--absolute-git-dir"];
  return (await execa("git", args, { cwd: worktree })).stdout;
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
    // A manager can leave a partial folder behind, which must not count as installed.
    await mkdir(join(worktree, "node_modules"), { recursive: true });
    await writeFile(
      join(await gitDirectory(worktree), "zedbee-install.json"),
      JSON.stringify({
        folders: ["."],
        pids: [],
        at: Date.now(),
        failed: true,
      }),
    );
    await expect(installWorktreePackages(worktree, { env })).rejects.toThrow(
      /Run "npm ci .*" in \./u,
    );
    await writeFile(lock, contents);
    await expect(installWorktreePackages(worktree, { env })).resolves.toEqual([
      ".",
    ]);
  });
});

describe("an install that did not finish", () => {
  it.runIf(process.platform !== "win32").each([
    // Bun's downloads fail when it runs many at once.
    ["bun", "bun.lock", "install --frozen-lockfile --network-concurrency=8\n"],
    ["pnpm", "pnpm-lock.yaml", "install --frozen-lockfile --prefer-offline\n"],
  ])(
    "uses %s even when npm left a lockfile behind",
    async (manager, lockfile, expected) => {
      const repo = await installedRepository();
      await repo.write(lockfile, "{}\n");
      await repo.git(["add", "--all"]);
      await repo.git(["commit", "-m", "use another manager"]);
      const worktree = await addWorktree(repo);
      const tools = `${repo.root}-tools`;
      worktrees.push(tools);
      await mkdir(tools);
      const script = '#!/bin/sh\necho "$@" > manager-arguments\n';
      await writeFile(join(tools, manager), script, { mode: 0o755 });
      await installWorktreePackages(worktree, {
        env: { ...env, PATH: `${tools}:${process.env.PATH}` },
      });
      expect(await readFile(join(worktree, "manager-arguments"), "utf8")).toBe(
        expected,
      );
    },
  );

  it.each([
    ["packageManager", { packageManager: "npm@11.0.0" }],
    ["devEngines", { devEngines: { packageManager: { name: "npm" } } }],
  ])(
    "uses npm when %s names it beside an old lockfile",
    async (_, manifest) => {
      const repo = await installedRepository();
      const before = JSON.parse(
        await readFile(join(repo.root, "package.json"), "utf8"),
      ) as object;
      await repo.write(
        "package.json",
        JSON.stringify({ ...before, ...manifest }),
      );
      await repo.write("yarn.lock", "# yarn lockfile v1\n");
      await repo.git(["add", "--all"]);
      await repo.git(["commit", "-m", "name npm"]);
      const worktree = await addWorktree(repo);
      await expect(installWorktreePackages(worktree, { env })).resolves.toEqual(
        ["."],
      );
      await expect(
        readFile(join(worktree, "node_modules/.package-lock.json"), "utf8"),
      ).resolves.toContain("zedbee");
    },
  );

  it("leaves a folder alone when npm did not install it elsewhere", async () => {
    const repo = await installedRepository();
    await repo.write("packages/a/package.json", '{"name":"a"}');
    await repo.write("packages/a/package-lock.json", "{}");
    // As pnpm leaves it, after installing from the root.
    await repo.write("packages/a/node_modules/.bin/tool", "");
    await repo.git(["add", "--all"]);
    await repo.git(["commit", "-m", "add a package"]);
    const worktree = await addWorktree(repo);
    await expect(installWorktreePackages(worktree, { env })).resolves.toEqual([
      ".",
    ]);
  });

  it("accepts packages the user then installed another way", async () => {
    const worktree = await addWorktree(await installedRepository());
    await writeFile(join(worktree, "package-lock.json"), "{}\n");
    await expect(installWorktreePackages(worktree, { env })).rejects.toThrow(
      "ZEDBEE_WORKTREE_INSTALL=off",
    );
    await execa(
      "npm",
      ["install", "--offline", "--no-package-lock", "--no-audit"],
      { cwd: worktree },
    );
    await expect(installWorktreePackages(worktree, { env })).resolves.toEqual(
      [],
    );
  });

  it.each([
    ["waits for a package manager that outlived its starter", 700],
    ["ignores a record whose process id was reused long ago", 3_600_000],
  ])("%s", async (_name, age) => {
    const worktree = await addWorktree(await installedRepository());
    const manager = execa("sleep", [age === 700 ? "1" : "30"], {
      reject: false,
    });
    await writeFile(
      join(await gitDirectory(worktree), "zedbee-install.json"),
      JSON.stringify({
        folders: ["."],
        pids: [manager.pid],
        at: Date.now() - age,
        failed: false,
      }),
    );
    const reports: string[] = [];
    await expect(
      installWorktreePackages(worktree, {
        env,
        report: (message) => reports.push(message),
      }),
    ).resolves.toEqual(["."]);
    expect(reports.some((line) => line.startsWith("Waiting"))).toBe(
      age === 700,
    );
    manager.kill();
  });

  it("does not wait for itself when an install script runs Swarm", async () => {
    const repo = await installedRepository();
    const manifest = JSON.parse(
      await readFile(join(repo.root, "package.json"), "utf8"),
    );
    manifest.scripts = {
      prepare: "node node_modules/zedbee/dist/checkout/start.mjs . scan",
    };
    await repo.write("package.json", JSON.stringify(manifest));
    await repo.git(["commit", "-am", "scan in prepare"]);
    await expect(
      installWorktreePackages(await addWorktree(repo), { env }),
    ).resolves.toEqual(["."]);
  });
});

describe("the first commit in a new worktree", () => {
  it("works when the main repository is bare", async () => {
    const repo = await installedRepository();
    const bare = `${repo.root}-bare.git`;
    worktrees.push(bare);
    await execa("git", ["clone", "--bare", repo.root, bare]);
    const paths = ["one", "two"].map((name) => `${repo.root}-${name}`);
    for (const path of paths) {
      await execa("git", ["worktree", "add", "--detach", path], { cwd: bare });
      worktrees.push(path);
    }
    await execa("npm", ["ci", "--offline", "--no-audit"], { cwd: paths[0]! });
    const hook = join(bare, "hooks/pre-commit");
    await writeFile(
      hook,
      updateRawGitHook(null, await resolveHookCommand(paths[0]!)),
    );
    await chmod(hook, 0o755);
    const committed = await commitIn(paths[1]!);
    expect(committed.exitCode, committed.stderr).toBe(0);
    expect(committed.stderr).toMatch(/installing[^]*scanned scan/u);
  });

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
