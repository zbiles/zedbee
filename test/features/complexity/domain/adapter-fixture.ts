import type { Writable } from "../../../helpers/writable.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { changeSetOf } from "../../../helpers/change-set.js";

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

function changes(): ChangeSet {
  return changeSetOf([
    {
      path: "src/changed.ts",
      status: "modified",
      addedRanges: [{ start: 2, end: 3 }],
    },
  ]);
}

export async function complexityContext(
  checkId: CheckId,
): Promise<Writable<CheckRunContext>> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
    await fixture.write(
      "src/debt.ts",
      "export function debt(a: boolean) { if (a) { if (!a) return 1; } return 0; }\n",
    );
    await fixture.write(
      "src/untouched.ts",
      "export function untouched(a: boolean) { if (a) return 1; return 0; }\n",
    );
  }
  await baseline.write(
    "src/changed.ts",
    "export function changed(a: boolean) { if (a) return 1; return 0; }\n",
  );
  await staged.write(
    "src/changed.ts",
    [
      "export function changed(a: boolean) {",
      "  if (a) { if (!a) return 1; }",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );
  // The repository working tree is deliberately simpler than the staged snapshot.
  await live.write(
    "src/changed.ts",
    "export function changed() { return 0; }\n",
  );
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "recommended",
    checks: { [checkId]: { severity: "error", max: 1, blockWorsening: true } },
  });
  return {
    repositoryRoot: live.root,
    changeSet: changes(),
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
    policy: config.checks[checkId],
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}
