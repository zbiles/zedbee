import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import { collectMetricEntitySpans } from "../../../../src/core/findings/attribution/entities.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { createFilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import type { ResolvedCheckPolicy } from "../../../../src/core/configuration/resolved-config.js";
import type { Observation } from "../../../../src/core/findings/types.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";

export async function fixturePair() {
  const baseline = await createInspectionFixture();
  const target = await createInspectionFixture();
  for (const fixture of [baseline, target]) {
    await fixture.writeJson("package.json", {
      name: "root",
      workspaces: [
        "apps/**",
        "packages/*",
        "links/*",
        "reports",
        "reports-archive",
      ],
    });
    await fixture.write(
      "src/index.ts",
      "export function run() { return 1; }\n",
    );
    await fixture.write(
      "test/app.test.ts",
      "export function testRun() { return 1; }\n",
    );
    for (const workspace of ["reports", "reports-archive"]) {
      await fixture.writeJson(`${workspace}/package.json`, { name: workspace });
      await fixture.write(
        `${workspace}/src/index.ts`,
        "export const report = true;\n",
      );
    }
    await fixture.writeJson("apps/web/package.json", { name: "web" });
    await fixture.write("apps/web/src/index.ts", "export const web = true;\n");
    await fixture.writeJson("apps/web/nested/package.json", { name: "nested" });
    await fixture.write(
      "apps/web/nested/src/index.ts",
      "export const nested = true;\n",
    );
    await fixture.writeJson("packages/core/package.json", { name: "core" });
    await fixture.write(
      "packages/core/src/index.ts",
      "export const core = true;\n",
    );
    await fixture.writeJson("packages/linked-real/package.json", {
      name: "linked",
    });
    await fixture.write(
      "packages/linked-real/src/index.ts",
      "export const linked = true;\n",
    );
    await fixture.symlink("../packages/linked-real", "links/linked");
  }
  return { baseline, target };
}

export async function context(
  checkId: CheckId,
  target: CheckTarget,
  policy: ResolvedCheckPolicy,
  changeSet?: ChangeSet,
): Promise<CheckRunContext> {
  const fixtures = await fixturePair();
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  const effectiveChangeSet =
    changeSet ??
    ({
      files: new Map(),
      isEmpty: false,
      containsAddedLine: () => false,
    } satisfies ChangeSet);
  const effectiveConfig = {
    ...config,
    checks: { ...config.checks, [checkId]: policy },
  };
  return {
    repositoryRoot: fixtures.target.root,
    changeSet: effectiveChangeSet,
    config: effectiveConfig,
    snapshots: {
      baselineDir: fixtures.baseline.root,
      targetDir: fixtures.target.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(fixtures.baseline.root),
    targetInspection: await inspectRepository(fixtures.target.root),
    target,
    policy,
    policyForFile: createFilePolicyResolver(
      effectiveConfig,
      effectiveChangeSet,
    ),
    signal: new AbortController().signal,
  };
}

export function located(check: CheckId, file: string): Observation {
  return {
    check,
    rule: "fixture",
    identity: `fixture:${file}`,
    severity: "error",
    message: "Fixture observation",
    location: { file, startLine: 1, endLine: 1 },
  };
}

export function metric(
  check: CheckId,
  value: number,
  limit?: number,
): Observation {
  const entity = collectMetricEntitySpans(
    "export function run() { return 1; }",
    "src/index.ts",
  )[0]!.entity;
  return {
    check,
    rule: "metric",
    identity: entity.identity,
    severity: "error",
    message: "Metric observation",
    entity,
    metric: {
      name: "fixture-metric",
      value,
      ...(limit === undefined ? {} : { limit }),
    },
  };
}
