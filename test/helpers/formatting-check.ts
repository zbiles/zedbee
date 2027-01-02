import { onTestFinished } from "vitest";
import { resolveConfig } from "../../src/core/configuration/profiles.js";
import type { ResolvedConfig } from "../../src/core/configuration/resolved-config.js";
import { GitClient } from "../../src/core/git/client.js";
import { readStagedChangeSet } from "../../src/core/git/read-change-set.js";
import { buildSnapshotPair } from "../../src/core/git/snapshot/build.js";
import { inspectRepository } from "../../src/core/project/inspect-repository.js";
import { prettierAdapter } from "../../src/features/formatting/domain/adapter.js";
import { testFilePolicyResolver } from "./file-policy.js";
import type { createGitRepository } from "./git-repository.js";

export function formattingConfig(
  when: "relevant" | "always" = "relevant",
): ResolvedConfig {
  return resolveConfig({
    schemaVersion: 2,
    profile: "recommended",
    checks: { formatting: { when } },
  });
}

/** Runs the real formatting check on what is staged. */
export async function runFormattingCheck(
  repository: Awaited<ReturnType<typeof createGitRepository>>,
  when: "relevant" | "always" = "relevant",
  resolvedConfig = formattingConfig(when),
  baseComparison = false,
) {
  const git = new GitClient(repository.root);
  const stagedChanges = await readStagedChangeSet(git);
  const snapshots = await buildSnapshotPair(repository.root, git);
  onTestFinished(() => snapshots.cleanup());
  return prettierAdapter.check({
    repositoryRoot: repository.root,
    baseComparison,
    changeSet: stagedChanges,
    config: resolvedConfig,
    snapshots,
    baselineInspection: await inspectRepository(snapshots.baselineDir),
    targetInspection: await inspectRepository(snapshots.targetDir),
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: resolvedConfig.checks.formatting,
    policyForFile: testFilePolicyResolver(resolvedConfig),
    signal: new AbortController().signal,
  });
}
