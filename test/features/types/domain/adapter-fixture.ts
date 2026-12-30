import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import {
  createInspectionFixtures,
  type InspectionFixture,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { changeSetOf } from "../../../helpers/change-set.js";

export const target = {
  id: ".",
  kind: "workspace" as const,
  relativeRoot: ".",
};

export async function fixtures(): Promise<{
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

export function changes(
  path = "src/value.ts",
  start = 1,
  end = start,
): ChangeSet {
  return changeSetOf([
    { path, status: "modified", addedRanges: [{ start, end }] },
  ]);
}

export async function context(
  value: Awaited<ReturnType<typeof fixtures>>,
  changeSet = changes(),
): Promise<CheckRunContext> {
  const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
  return {
    repositoryRoot: value.live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: value.baseline.root,
      targetDir: value.staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(value.baseline.root),
    targetInspection: await inspectRepository(value.staged.root),
    target,
    policy: config.checks.types,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}
