import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import {
  createInspectionFixtures,
  type InspectionFixture,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { changeSetOf } from "../../../helpers/change-set.js";

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

export const changes = changeSetOf;

export async function pair(): Promise<{
  baseline: InspectionFixture;
  staged: InspectionFixture;
  live: InspectionFixture;
}> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
  }
  return { baseline, staged, live };
}

export async function context(
  fixtures: Awaited<ReturnType<typeof pair>>,
  changeSet: ChangeSet,
): Promise<CheckRunContext> {
  const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
  return {
    repositoryRoot: fixtures.live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: fixtures.baseline.root,
      targetDir: fixtures.staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(fixtures.baseline.root),
    targetInspection: await inspectRepository(fixtures.staged.root),
    target,
    policy: config.checks.lint,
    policyForFile: testFilePolicyResolver(config, changeSet),
    signal: new AbortController().signal,
  };
}
