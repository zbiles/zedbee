import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { ObservationCacheStore } from "../../../../src/core/checks/cache/store.js";
import { renderText } from "../../../../src/features/scan/domain/report/formats/text.js";
import { renderJson } from "../../../../src/features/scan/domain/report/formats/json.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const CONFIG = JSON.stringify({
  schemaVersion: 2,
  profile: "fast",
  // Typed lint needs an installed TypeScript project.
  checks: { lint: "off" },
});

async function repositoryWithConfig() {
  const repo = await createGitRepository();
  await repo.write(".zedbeerc.jsonc", `${CONFIG}\n`);
  await repo.write("package.json", '{ "name": "sample", "private": true }\n');
  await repo.write("value.ts", "export const value = 1;\n");
  await repo.commitAll("baseline");
  return repo;
}

it("finds problems in unstaged and untracked files a staged scan misses", async () => {
  const repo = await repositoryWithConfig();
  await repo.write("value.ts", "export const value   =   2;\n");
  await repo.write("added.ts", "export const added   =   3;\n");
  const status = (await repo.git(["status", "--porcelain"])).stdout;

  const staged = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(staged).toMatchObject({ mode: "index", changedFileCount: 0 });

  const report = await runScan({
    repositoryRoot: repo.root,
    workingTree: true,
    merge: "auto",
    cache: false,
  });
  expect(
    report.checks.filter((check) => check.status === "incomplete"),
  ).toEqual([]);
  expect(report).toMatchObject({
    mode: "worktree",
    target: "worktree",
    baseline: "HEAD",
    outcome: "blocked",
    changedFileCount: 2,
  });
  const findings = report.checks.flatMap((check) => check.findings);
  expect(
    [...new Set(findings.map((finding) => finding.location?.file))].sort(),
  ).toEqual(["added.ts", "value.ts"]);
  // Fix commands read the index, so they must not be offered here.
  expect(findings.every((finding) => finding.automaticFix === undefined)).toBe(
    true,
  );
  expect((await repo.git(["status", "--porcelain"])).stdout).toBe(status);

  const text = renderText(report, { width: 100, color: false });
  expect(text).toContain(
    "Working tree · staged, unstaged, and untracked files · Git index unchanged",
  );
  expect(text).toContain("Working-tree changes: 1 added · 1 modified");
  expect(text).toContain("SCAN BLOCKED");
  expect(text).not.toMatch(/Commit (?:allowed|blocked)/iu);
  expect(JSON.parse(renderJson(report))).toMatchObject({
    mode: "worktree",
    target: "worktree",
  });
});

it("never says a commit is allowed when nothing changed", async () => {
  const repo = await repositoryWithConfig();
  const report = await runScan({
    repositoryRoot: repo.root,
    workingTree: true,
    cache: false,
  });
  expect(report).toMatchObject({ mode: "worktree", outcome: "pass" });
  const text = renderText(report, { width: 100, color: false });
  expect(text).toContain("No working-tree changes. Scan passed.");
  expect(text).not.toMatch(/Commit allowed/iu);
});

it("lets the later staged scan reuse its results", async () => {
  const repo = await repositoryWithConfig();
  const root = await mkdtemp(join(tmpdir(), "zedbee-working-tree-cache-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await repo.write("value.ts", "export const value = 2;\n");
  let reused = 0;
  const store = new ObservationCacheStore({ root });
  const get = store.get.bind(store);
  store.get = async (key) => {
    const cached = await get(key);
    if (cached !== undefined) reused += 1;
    return cached;
  };
  const scan = (workingTree: boolean) =>
    runScan({
      repositoryRoot: repo.root,
      cache: store,
      ...(workingTree ? { workingTree } : {}),
    });
  await scan(true);
  expect(reused).toBe(0);
  await repo.git(["add", "value.ts"]);
  const staged = await scan(false);
  expect(staged).toMatchObject({ mode: "index", outcome: "pass" });
  expect(reused).toBeGreaterThan(0);
});

it("compares unstaged merge edits with every parent", async () => {
  const repo = await repositoryWithConfig();
  await repo.git(["checkout", "-b", "other"]);
  await repo.write("other.ts", "export const other   =   1;\n");
  await repo.commitAll("other");
  await repo.git(["checkout", "-"]);
  await repo.write("value.ts", "export const value = 2;\n");
  await repo.commitAll("ours");
  await repo.git(["merge", "--no-commit", "--no-ff", "other"]);
  await repo.write("new.ts", "export const added   =   3;\n");
  const report = await runScan({
    repositoryRoot: repo.root,
    workingTree: true,
    merge: "auto",
    cache: false,
  });
  expect(report).toMatchObject({ mode: "worktree", outcome: "blocked" });
  expect(report.mergeParents).toHaveLength(2);
  expect(
    report.summary.findings.map((finding) => finding.location?.file),
  ).toEqual(["new.ts"]);
});

it("rejects a working-tree scan of a committed range", async () => {
  const repo = await repositoryWithConfig();
  await expect(
    runScan({ repositoryRoot: repo.root, workingTree: true, baseRef: "HEAD" }),
  ).rejects.toThrow(TypeError);
});
