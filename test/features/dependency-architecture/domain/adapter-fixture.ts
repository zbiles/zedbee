import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import { dependencyArchitectureAdapter } from "../../../../src/features/dependency-architecture/domain/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import {
  type createInspectionFixture,
  createInspectionFixtures,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { changeSetOf } from "../../../helpers/change-set.js";

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

export function changes(...paths: string[]): ChangeSet {
  return changeSetOf(
    paths.map((path) => ({
      path,
      status: "modified",
      addedRanges: [{ start: 1, end: 3 }],
    })),
  );
}

export async function edgeContext(
  targetSource: string,
  extra: (
    fixture: Awaited<ReturnType<typeof createInspectionFixture>>,
  ) => Promise<void>,
  dependencies: {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  } = { devDependencies: { vitest: "4.1.10" } },
  sourcePath = "src/changed.ts",
): Promise<CheckRunContext> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      ...dependencies,
    });
    await extra(fixture);
  }
  await baseline.write(sourcePath, "export const changed = 1;\n");
  await staged.write(sourcePath, targetSource);
  await live.write(sourcePath, "export const changed = 'live';\n");
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    repositoryRoot: live.root,
    changeSet: changes(sourcePath),
    config,
    snapshots: {
      baselineDir: baseline.root,
      targetDir: staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(baseline.root),
    targetInspection: await inspectRepository(staged.root),
    target,
    policy: config.checks.dependencyArchitecture,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

export async function stagedFindings(context: CheckRunContext) {
  const set = await dependencyArchitectureAdapter.collect(context);
  const result = await observationCheckResult(
    "dependencyArchitecture",
    set,
    context,
    true,
  );
  return result.findings.filter(({ attribution }) => attribution.staged);
}
