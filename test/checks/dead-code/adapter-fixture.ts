import { sourceEntityName } from "../../../src/findings/attribution/source-identity.js";
import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

export const knipName = (name: string) =>
  sourceEntityName(JSON.stringify([name]));

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

export function changes(path: string): ChangeSet {
  return {
    files: new Map([
      [
        path,
        {
          path,
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === path && line === 1;
    },
  };
}

export async function context(
  baselineLib: string,
  stagedLib: string,
  stagedManifest: Record<string, unknown> = {},
  extra: (
    fixture: Awaited<ReturnType<typeof createInspectionFixture>>,
  ) => Promise<void> = async () => undefined,
): Promise<CheckRunContext> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
  for (const fixture of [baseline, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      main: "src/index.ts",
      ...stagedManifest,
    });
  }
  for (const fixture of [baseline, staged, live]) await extra(fixture);
  await staged.writeJson("package.json", {
    name: "fixture",
    private: true,
    main: "src/index.ts",
    ...stagedManifest,
  });
  for (const fixture of [baseline, staged, live]) {
    await fixture.write(
      "src/index.ts",
      "import { used } from './lib.js'; console.log(used);\n",
    );
  }
  await baseline.write("src/lib.ts", baselineLib);
  await staged.write("src/lib.ts", stagedLib);
  await live.write("src/lib.ts", "export const used = 'live';\n");
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    repositoryRoot: live.root,
    changeSet: changes("src/lib.ts"),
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
    policy: config.checks.deadCode,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}
