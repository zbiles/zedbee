import { describe, expect, it, vi } from "vitest";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { collectMetricEntitySpans } from "../../../../../src/core/findings/attribution/entities.js";
import { observationCheckResult } from "../../../../../src/features/check-engine/domain/results/observation-result.js";
import type { Observation } from "../../../../../src/core/findings/types.js";
import {
  context,
  located,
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

describe("observationCheckResult", () => {
  it("validates changed entities once for all metrics in a result", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const source = Array.from(
      { length: 60 },
      (_, i) => `function item${i}() { return 1; }`,
    ).join("\n");
    const runContext = await context(
      "cyclomaticComplexity",
      target,
      {
        severity: "error",
        when: "relevant",
        max: 20,
        blockWorsening: true,
      },
      {
        files: new Map([
          [
            "src/index.ts",
            {
              path: "src/index.ts",
              status: "modified",
              addedRanges: [{ start: 1, end: 60 }],
            },
          ],
        ]),
        isEmpty: false,
        containsAddedLine: () => true,
      },
    );
    await fsPromises.writeFile(
      join(runContext.snapshots.targetDir, "src/index.ts"),
      source,
    );
    const targetObservations = collectMetricEntitySpans(
      source,
      "src/index.ts",
    ).map(({ entity }, index): Observation => ({
      check: "cyclomaticComplexity",
      rule: "metric",
      identity: entity.identity,
      severity: "error",
      message: "Metric observation",
      entity,
      metric: { name: "fixture-metric", value: index % 2 === 0 ? 21 : 1 },
    }));
    metricWork.entityIdentityReads = 0;
    const result = await observationCheckResult(
      "cyclomaticComplexity",
      {
        checkId: "cyclomaticComplexity",
        target,
        baselineObservations: [],
        targetObservations,
      },
      runContext,
      true,
    );
    expect(result.findings).toHaveLength(60);
    expect(
      result.findings.filter(({ attribution }) => attribution.staged),
    ).toHaveLength(30);
    expect(metricWork.entityIdentityReads).toBeLessThanOrEqual(180);
  });

  it("attributes manifest entities without parsing them as JavaScript", async () => {
    const target = { id: ".", kind: "workspace" as const, relativeRoot: "." };
    const runContext = await context(
      "deadCode",
      target,
      { severity: "error", when: "relevant" },
      {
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
        containsAddedLine: (file, line) =>
          file === "package.json" && line === 1,
      },
    );

    const result = await observationCheckResult(
      "deadCode",
      {
        checkId: "deadCode",
        target,
        baselineObservations: [],
        targetObservations: [
          {
            ...located("deadCode", "package.json"),
            identity: "dependencies:package.json:unused",
            entity: {
              kind: "knip-dependencies",
              name: "unused",
              file: "package.json",
            },
          },
        ],
        projectDelta: true,
      },
      runContext,
      true,
    );

    expect(result.status).toBe("completed");
    expect(result.findings).toEqual([
      expect.objectContaining({
        location: expect.objectContaining({ file: "package.json" }),
        attribution: expect.objectContaining({
          staged: true,
          evidence: expect.arrayContaining(["project-delta"]),
        }),
      }),
    ]);
  });

  it("rejects duplicate metric fingerprints on either snapshot side", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const runContext = await context("cyclomaticComplexity", target, {
      severity: "error",
      when: "relevant",
      max: 20,
      blockWorsening: true,
    });
    const duplicate = metric("cyclomaticComplexity", 21);

    for (const [baselineObservations, targetObservations] of [
      [[duplicate, duplicate], []],
      [[], [duplicate, duplicate]],
    ] as const) {
      await expect(
        observationCheckResult(
          "cyclomaticComplexity",
          {
            checkId: "cyclomaticComplexity",
            target,
            baselineObservations,
            targetObservations,
          },
          runContext,
          true,
        ),
      ).rejects.toThrow(TypeError);
    }
  });

  it.each([
    ["lint", { severity: "error", when: "relevant" }],
    ["cyclomaticComplexity", { severity: "error", when: "relevant" }],
    ["readabilityComplexity", { severity: "error", when: "relevant" }],
    ["duplication", { severity: "error", when: "relevant" }],
  ] as const)(
    "rejects a baseline-only %s metric before empty-target pairing",
    async (checkId, policy) => {
      const target = {
        id: ".",
        kind: "repository" as const,
        relativeRoot: ".",
      };
      const runContext = await context(checkId, target, policy);

      await expect(
        observationCheckResult(
          checkId,
          {
            checkId,
            target,
            baselineObservations: [metric(checkId, 15)],
            targetObservations: [],
          },
          runContext,
          true,
        ),
      ).rejects.toThrow(TypeError);
    },
  );
});
