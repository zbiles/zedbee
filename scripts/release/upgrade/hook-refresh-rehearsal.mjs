import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitStaged } from "./hook-commit.mjs";
import { reportingHook } from "./hook-report.mjs";

const REFRESH_COMMAND = [
  "init",
  "--hook",
  "husky",
  "--workflow",
  "none",
  "--format",
  "json",
];

function diagnostic({ cliJson }, id) {
  return cliJson(["doctor", "--format", "json"], [0, 2]).diagnostics.find(
    (candidate) => candidate.id === id,
  );
}

/** One scan, started the current way, with nothing left of the old command. */
function assertRefreshedHook(body) {
  assert.equal(body.split("scan --hook-invocation").length - 1, 1);
  assert.match(body, /dist\/checkout\/start\.mjs/u);
  assert.doesNotMatch(body, /dist\/cli\.js/u);
}

function assertProjectFormatting(consumer) {
  const formatting = diagnostic(consumer, "project-prettier");
  assert.equal(formatting?.status, "pass", JSON.stringify(formatting));
}

/** Refresh the prior release's hook bodies; a second run must change nothing. */
function refreshHooks({ fixture, hook, stockHook, cliJson }) {
  // Refresh the real prior-release bodies, then verify the canonical layout
  // without the test-only JSON output flags.
  writeFileSync(hook, stockHook);
  assert.equal(cliJson([...REFRESH_COMMAND, "--yes"]).applied, true);
  const refreshedBody = readFileSync(hook, "utf8");
  assertRefreshedHook(refreshedBody);
  assert.match(refreshedBody, /existing project command/u);
  const mergeHook = join(fixture, ".husky", "pre-merge-commit");
  assertRefreshedHook(readFileSync(mergeHook, "utf8"));
  const preview = cliJson(REFRESH_COMMAND);
  assert.ok(
    preview.proposal.files.every(
      ({ relativePath, beforeHash, afterHash }) =>
        !relativePath.startsWith(".husky/") || beforeHash === afterHash,
    ),
    JSON.stringify(preview.proposal.files),
  );
  return refreshedBody;
}

function assertRefreshedState(consumer) {
  const { git, cliJson } = consumer;
  // Current hooks with an ignored Husky runtime are active here, but doctor
  // warns that fresh worktrees may lack the dispatcher.
  const hookState = diagnostic(consumer, "hook-state");
  assert.equal(hookState?.status, "warning", JSON.stringify(hookState));
  assert.match(
    hookState.message,
    /hook is active here, but its dispatcher runtime is not tracked/u,
  );
  git(["add", "--all"]);
  const scan = cliJson(["scan", "--format", "json", "--no-service"]);
  assert.equal(scan.outcome, "pass");
  assert.equal(scan.hookUpdate, undefined);
  assert.equal(git(["ls-files", "--", ".husky/_"]), "");
}

/** Commit from a linked worktree that activated Husky the usual way. */
function commitFromLinkedWorktree(consumer) {
  const { git, web, iteration } = consumer;
  const linked = join(iteration, "ordinary-linked-worktree");
  git(["worktree", "add", "--detach", linked, "HEAD"]);
  try {
    const linkedWeb = join(linked, "web");
    cpSync(join(web, "node_modules"), join(linkedWeb, "node_modules"), {
      recursive: true,
      verbatimSymlinks: true,
    });
    consumer.activateHusky(
      linkedWeb,
      linked,
      "Activate ordinary Husky in a fresh worktree",
    );
    writeFileSync(join(linked, "ordinary.md"), "Ordinary linked worktree.\n");
    git(["add", "ordinary.md"], { cwd: linked });
    const report = commitStaged(consumer, "Ordinary linked worktree", {
      cwd: linked,
    });
    assert.equal(report.outcome, "pass");
    assert.equal(git(["ls-files", "--", ".husky/_"], { cwd: linked }), "");
  } finally {
    git(["worktree", "remove", "--force", linked]);
  }
}

/** Existing lint debt must not block an unrelated edit to the same file. */
function commitBesideLintDebt({ fixture, git, cliJson }) {
  const lintPath = "web/lint-example.ts";
  const lintSource = "const unused = 1;\nexport const answer = 2;\n";
  const stage = (source) => {
    writeFileSync(join(fixture, lintPath), source);
    git(["add", "--", lintPath]);
  };
  const scan = (statuses) =>
    cliJson(["scan", "--format", "json", "--no-service"], statuses);
  stage(lintSource);
  const lintReport = scan([1]);
  assert.ok(
    lintReport.checks.some((check) =>
      check.findings.some(
        (finding) => finding.rule === "@typescript-eslint/no-unused-vars",
      ),
    ),
    JSON.stringify(lintReport.checks),
  );
  // Establish a baseline containing the lint debt in this disposable fixture.
  git([
    "commit",
    "--no-gpg-sign",
    "--no-verify",
    "-m",
    "Fixture with pre-existing lint debt",
  ]);
  stage(lintSource.replace("answer = 2", "answer = 3"));
  assert.equal(scan([0]).outcome, "pass");
  git([
    "commit",
    "--no-gpg-sign",
    "-m",
    "Unrelated edit to existing lint debt",
  ]);
}

/** Rerun init on a project whose hooks an earlier release wrote. */
export function rehearseHookRefresh(consumer) {
  const { git, hook } = consumer;
  assertProjectFormatting(consumer);
  const refreshedBody = refreshHooks(consumer);
  assertRefreshedState(consumer);
  writeFileSync(hook, reportingHook(refreshedBody));
  git(["add", "--all"]);
  // The upgrade already committed these hooks, so a second refresh adds nothing.
  assert.equal(git(["diff", "--cached", "--name-only"]), "");
  commitFromLinkedWorktree(consumer);
  commitBesideLintDebt(consumer);
}
