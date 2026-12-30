import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet, ChangedFile } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import {
  createInspectionFixture,
  type InspectionFixture,
} from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

export function changes(files: readonly ChangedFile[]): ChangeSet {
  const map = new Map(files.map((file) => [file.path, file]));
  return {
    files: map,
    isEmpty: map.size === 0,
    containsAddedLine(file, line) {
      return (
        map
          .get(file)
          ?.addedRanges.some(
            (range) => line >= range.start && line <= range.end,
          ) ?? false
      );
    },
  };
}

export async function pair(): Promise<{
  baseline: InspectionFixture;
  staged: InspectionFixture;
  live: InspectionFixture;
}> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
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
