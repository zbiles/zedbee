import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import { resolveInteractiveHookChoices } from "../../../../src/features/init/cli/hook-choices.js";
import { installTrackedHooks } from "../../../../src/features/init/domain/tracked-hooks.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

beforeEach(() => {
  vi.stubEnv("CI", "");
  vi.stubEnv("HUSKY", "");
});
afterEach(() => vi.unstubAllEnvs());

/** A main checkout with one linked worktree, and optionally a local hook. */
async function twoCheckouts(localHook: boolean) {
  const main = await createGitRepository("zedbee-main-");
  await main.write("package.json", '{"name":"fixture"}\n');
  await main.commitAll("first");
  const linked = join(await mkdtemp(join(tmpdir(), "zedbee-linked-")), "wt");
  onTestFinished(() =>
    rm(join(linked, ".."), { recursive: true, force: true }),
  );
  await main.git(["worktree", "add", "-b", "linked", linked]);
  if (localHook) {
    const { change } = await detectHookIntegration(main.root, "raw");
    await main.write(".git/hooks/pre-commit", change!.after);
    await chmod(join(main.root, ".git/hooks/pre-commit"), 0o755);
  }
  return { main, linked };
}

async function startingChoice(root: string) {
  const { selection } = await resolveInteractiveHookChoices({
    repositoryRoot: root,
    requested: "auto",
    detected: await detectHookIntegration(root, "auto"),
    hookCommand: undefined,
  });
  return selection;
}

it("names the checkouts that tracked setup leaves without hooks", async () => {
  const { main, linked } = await twoCheckouts(true);
  const { activation } = await detectHookIntegration(linked, "tracked");
  expect(activation.notices).toEqual([
    expect.stringContaining(`files: ${await realpath(main.root)}.`),
  ]);
  expect(activation.message).toContain("--hook raw");
});

it("says nothing when this is the only checkout", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"fixture"}\n');
  const { activation } = await detectHookIntegration(repo.root, "tracked");
  expect(activation.notices).toBeUndefined();
});

it.each([
  [true, "raw"],
  [false, "tracked"],
])(
  "starts on a choice that keeps other checkouts' hooks (local hook: %s)",
  async (localHook, choice) => {
    const { linked } = await twoCheckouts(localHook);
    expect(await startingChoice(linked)).toBe(choice);
  },
);

it("keeps the hooks setting on install until every checkout has the files", async () => {
  const { main, linked } = await twoCheckouts(true);
  const setting = () => main.git(["config", "--get", "core.hooksPath"]);
  await installTrackedHooks(await realpath(linked));
  expect((await setting()).stdout).toBe("");

  await main.write(".husky/_/pre-commit", "#!/bin/sh\n");
  await installTrackedHooks(await realpath(linked));
  expect((await setting()).stdout).toBe(".husky/_");
});
