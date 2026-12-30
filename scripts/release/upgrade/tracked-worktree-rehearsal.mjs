import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportingHook } from "./hook-report.mjs";

/** Switch to tracked hooks and return the hook files init proposed. */
function initializeTrackedHook({ hook, cliJson }) {
  const setup = cliJson([
    "init",
    "--hook",
    "tracked",
    "--workflow",
    "none",
    "--yes",
    "--format",
    "json",
  ]);
  assert.equal(setup.applied, true);
  assert.equal(setup.proposal.hookActivation.status, "active");
  const runtime = setup.proposal.files.filter(({ relativePath }) =>
    relativePath.startsWith(".husky/_/"),
  );
  const isExecutable = ({ mode }) => (mode & 0o111) !== 0;
  const executable = runtime
    .filter(isExecutable)
    .map(({ relativePath }) => relativePath);
  const data = runtime
    .filter((file) => !isExecutable(file))
    .map(({ relativePath }) => relativePath)
    .filter((path) => path !== ".husky/_/.gitignore");
  assert.ok(executable.includes(".husky/_/pre-commit"));
  assert.ok(executable.includes(".husky/_/pre-merge-commit"));
  assert.ok(data.includes(".husky/_/h"));
  const body = readFileSync(hook, "utf8");
  assert.match(body, /Zedbee could not start/u);
  writeFileSync(hook, reportingHook(body));
  return { executable, data };
}

function commitTrackedHook({ git }, { executable, data }) {
  git(["add", "--all"]);
  git(["add", "--force", "--chmod=+x", "--", ...executable]);
  git(["add", "--force", "--", ...data]);
  git(["commit", "--no-gpg-sign", "-m", "Track worktree hook activation"]);
  return git(["rev-parse", "HEAD"]);
}

/** Neither a commit nor a merge may pass before Swarm is installed. */
function assertUninstalledWorktreeBlocks(linkedGit, linked, base) {
  const assertSetupBlocked = (args) => {
    const output = linkedGit(args, {
      expectedStatuses: [1],
      combinedOutput: true,
    });
    assert.match(output, /Zedbee could not start/u);
    assert.match(output, /web\/node_modules\/zedbee/u);
    assert.equal(linkedGit(["rev-parse", "HEAD"]), base);
  };
  assertSetupBlocked([
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-m",
    "Uninstalled commit",
  ]);
  writeFileSync(join(linked, "incoming.md"), "Incoming worktree change.\n");
  linkedGit(["add", "incoming.md"]);
  linkedGit([
    "commit",
    "--no-gpg-sign",
    "--no-verify",
    "-m",
    "Incoming change",
  ]);
  const incoming = linkedGit(["rev-parse", "HEAD"]);
  linkedGit(["checkout", "--detach", base]);
  assertSetupBlocked([
    "merge",
    "--no-ff",
    "--no-edit",
    "--no-gpg-sign",
    incoming,
  ]);
}

/** Tracked hooks must work in a new worktree without any setup there. */
export function rehearseTrackedWorktree(consumer) {
  const { git, iteration } = consumer;
  const base = commitTrackedHook(consumer, initializeTrackedHook(consumer));
  const linked = join(iteration, "fresh-linked-worktree");
  git(["worktree", "add", "--detach", linked, base]);
  try {
    assertUninstalledWorktreeBlocks(
      (args, overrides) => git(args, { cwd: linked, ...overrides }),
      linked,
      base,
    );
  } finally {
    // The blocked merge intentionally leaves an in-progress merge in this fixture.
    git(["worktree", "remove", "--force", linked]);
  }
}
