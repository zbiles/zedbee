import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { CheckId } from "../../../src/configuration/schema.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

export const target: CheckTarget = {
  id: ".",
  kind: "workspace",
  relativeRoot: ".",
};

function changes(): ChangeSet {
  return {
    files: new Map([
      [
        "src/changed.ts",
        {
          path: "src/changed.ts",
          status: "modified",
          addedRanges: [{ start: 2, end: 3 }],
        },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === "src/changed.ts" && line >= 2 && line <= 3;
    },
  };
}

export async function complexityContext(
  checkId: CheckId,
): Promise<CheckRunContext> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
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
