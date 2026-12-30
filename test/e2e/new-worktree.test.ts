import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createGitRepository } from "../helpers/git-repository.js";
import { sharedPackedTarball } from "../helpers/packed-install.js";

const root = join(import.meta.dirname, "../..");
let scratch: string;
let tarball: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "zedbee-new-worktree-"));
  const shared = sharedPackedTarball();
  if (shared !== null) {
    tarball = shared.path;
    return;
  }
  const packed = await execa(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", scratch],
    { cwd: root, stdin: "ignore" },
  );
  tarball = join(scratch, JSON.parse(packed.stdout)[0].filename);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function run(cwd: string, command: string, args: readonly string[]) {
  return execa(command, args, {
    cwd,
    reject: false,
    stdin: "ignore",
    // Vitest and CI variables would otherwise turn hook setup off.
    env: { CI: "", HUSKY: "1", ZEDBEE_TELEMETRY_DISABLED: "1" },
  });
}

/** A repository whose nested project installed the packed release and hooks. */
async function configuredRepository() {
  const repository = await createGitRepository("zedbee-worktree-main-");
  await mkdir(join(repository.root, "web/vendor"), { recursive: true });
  await copyFile(tarball, join(repository.root, "web/vendor/zedbee.tgz"));
  await repository.write(".gitignore", "node_modules\n");
  await repository.write(
    "web/package.json",
    JSON.stringify({
      name: "web",
      private: true,
      type: "module",
      devDependencies: { zedbee: "file:vendor/zedbee.tgz" },
    }),
  );
  await repository.write("web/src/value.js", "export const value = 1;\n");
  const web = join(repository.root, "web");
  const installed = await run(web, "npm", ["install", "--no-audit"]);
  expect(installed.exitCode, installed.stderr).toBe(0);
  const initialized = await run(web, "npx", [
    "--no-install",
    "zedbee",
    "init",
    "--profile",
    "fast",
    "--yes",
  ]);
  expect(initialized.exitCode, initialized.stderr).toBe(0);
  await repository.git(["add", "--all"]);
  const committed = await repository.git([
    "commit",
    "--no-verify",
    "-m",
    "Set up Swarm",
  ]);
  expect(committed.exitCode, committed.stderr).toBe(0);
  return repository;
}

it("commits and scans in a brand-new worktree with no setup", async () => {
  const repository = await configuredRepository();
  const commit = join(scratch, "commit");
  const scan = join(scratch, "scan");
  for (const path of [commit, scan])
    await repository.git(["worktree", "add", "--detach", path]);

  await writeFile(
    join(commit, "web/src/value.js"),
    'export const value = eval("2");\n',
  );
  await run(commit, "git", ["add", "--all"]);
  const blocked = await run(commit, "git", ["commit", "-m", "Unsafe"]);
  expect(blocked.exitCode, blocked.stderr).not.toBe(0);
  expect(blocked.stderr).toContain("installing this new worktree's packages");
  expect(blocked.stdout + blocked.stderr).toContain("eval");
  expect(existsSync(join(commit, "web/node_modules/zedbee"))).toBe(true);

  await writeFile(
    join(commit, "web/src/value.js"),
    "export const value = 2;\n",
  );
  await run(commit, "git", ["add", "--all"]);
  const accepted = await run(commit, "git", ["commit", "-m", "Safe"]);
  expect(accepted.exitCode, accepted.stdout + accepted.stderr).toBe(0);
  expect(accepted.stderr).not.toContain("installing");

  const starter = join(
    repository.root,
    "web/node_modules/zedbee/dist/checkout/start.mjs",
  );
  const scanned = await run(scan, process.execPath, [
    starter,
    "web",
    "scan",
    "--format",
    "json",
  ]);
  expect(scanned.exitCode, scanned.stderr).toBe(0);
  expect(JSON.parse(scanned.stdout)).toMatchObject({ outcome: "pass" });
  expect((await run(scan, "git", ["status", "--porcelain"])).stdout).toBe("");
});
