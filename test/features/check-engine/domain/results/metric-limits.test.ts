import { describe, expect, it, vi } from "vitest";
import { collectMetricEntitySpans } from "../../../../../src/core/findings/attribution/entities.js";
import { observationCheckResult } from "../../../../../src/features/check-engine/domain/results/observation-result.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { createFilePolicyResolver } from "../../../../../src/core/configuration/file-policy.js";
import type { CheckId } from "../../../../../src/core/catalog/check-ids.js";
import type { Observation } from "../../../../../src/core/findings/types.js";
import type { ChangeSet } from "../../../../../src/core/git/change-set.js";
import {
  context,
  metric,
} from "../../../../core/checks/results/observation-fixture.js";

const metricWork = vi.hoisted(() => ({ entityIdentityReads: 0 }));

vi.mock(
  "../../../../../src/core/findings/attribution/entities.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../../src/core/findings/attribution/entities.js")
      >();
    return {
      ...actual,
      collectChangedEntities: (
        ...args: Parameters<typeof actual.collectChangedEntities>
      ) =>
        actual.collectChangedEntities(...args).map((entity) => ({
          ...entity,
          get identity() {
            metricWork.entityIdentityReads++;
            return entity.identity;
          },
        })),
    };
  },
);

// Count actual filesystem work, retaining containment and identity checks.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    lstat: vi.fn(actual.lstat),
  };
});

function metricAt(
  check: CheckId,
  value: number,
  file: string,
  name: string,
): Observation {
  const entity = collectMetricEntitySpans(
    `export function ${name}() { return 1; }`,
    file,
  )[0]!.entity;
  return {
    ...metric(check, value),
    identity: entity.identity,
    entity,
  };
}

describe("observationCheckResult", () => {
  it("uses only the exact check policy limit and rejects unsupported metric checks", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const changeSet: ChangeSet = {
      files: new Map([
        [
          "src/index.ts",
          {
            path: "src/index.ts",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    const complexityContext = await context(
      "cyclomaticComplexity",
      target,
      { severity: "error", when: "relevant", max: 20, blockWorsening: true },
      changeSet,
    );
    const result = await observationCheckResult(
      "cyclomaticComplexity",
      {
        checkId: "cyclomaticComplexity",
        target,
        baselineObservations: [],
        targetObservations: [metric("cyclomaticComplexity", 15, 10)],
      },
      complexityContext,
      true,
    );

    expect(result.findings[0]?.attribution).toEqual({
      kind: "none",
      staged: false,
      evidence: [],
    });

    const lintContext = await context("lint", target, {
      severity: "error",
      when: "relevant",
    });
    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [metric("lint", 15, 10)],
        },
        lintContext,
        false,
      ),
    ).rejects.toThrow(TypeError);
  });

  it("resolves the metric limit for each target observation file", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        cyclomaticComplexity: {
          severity: "error",
          max: 10,
          blockWorsening: true,
        },
      },
      overrides: [
        {
          files: ["test/**"],
          checks: { cyclomaticComplexity: { max: 20 } },
        },
      ],
    });
    const changeSet: ChangeSet = {
      files: new Map(
        ["src/index.ts", "test/app.test.ts"].map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    const runContext = {
      ...(await context(
        "cyclomaticComplexity",
        target,
        config.checks.cyclomaticComplexity,
        changeSet,
      )),
      config,
    };
    const policyForFile = createFilePolicyResolver(config, changeSet);
    const result = await observationCheckResult(
      "cyclomaticComplexity",
      {
        checkId: "cyclomaticComplexity",
        target,
        baselineObservations: [],
        targetObservations: [
          metricAt("cyclomaticComplexity", 15, "src/index.ts", "run"),
          metricAt("cyclomaticComplexity", 15, "test/app.test.ts", "testRun"),
        ],
      },
      { ...runContext, policyForFile },
      true,
    );

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([
      expect.objectContaining({
        attribution: expect.objectContaining({
          evidence: expect.arrayContaining(["limit:10"]),
        }),
      }),
    ]);
  });

  it("treats vulnerability severity metrics as baseline annotations", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const changeSet: ChangeSet = {
      files: new Map([
        [
          "package.json",
          {
            path: "package.json",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    const runContext = await context(
      "vulnerabilities",
      target,
      { severity: "error", when: "relevant", onUnavailable: "block" },
      changeSet,
    );
    const vulnerability: Observation = {
      check: "vulnerabilities",
      rule: "GHSA-test",
      identity: '["GHSA-test","npm","fixture","package.json"]',
      severity: "error",
      message: "GHSA-test affects fixture@1.0.0",
      location: { file: "package.json" },
      metric: { name: "cvss", value: 9.8 },
    };

    const newResult = await observationCheckResult(
      "vulnerabilities",
      {
        checkId: "vulnerabilities",
        target,
        baselineObservations: [],
        targetObservations: [vulnerability],
      },
      runContext,
      true,
    );
    expect(newResult.findings[0]?.attribution.staged).toBe(true);

    const existingResult = await observationCheckResult(
      "vulnerabilities",
      {
        checkId: "vulnerabilities",
        target,
        baselineObservations: [
          { ...vulnerability, message: "GHSA-test affects fixture@0.9.0" },
        ],
        targetObservations: [vulnerability],
      },
      runContext,
      true,
    );
    expect(existingResult.findings[0]?.attribution.staged).toBe(false);
  });
});
