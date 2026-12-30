import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import {
  createInspectionFixture,
  type InspectionFixture,
} from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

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

export function changes(
  path = "src/value.ts",
  start = 1,
  end = start,
): ChangeSet {
  return {
    files: new Map([
      [
        path,
        { path, status: "modified" as const, addedRanges: [{ start, end }] },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === path && line >= start && line <= end;
    },
  };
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
