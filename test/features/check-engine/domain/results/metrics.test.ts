import { describe, expect, it } from "vitest";
import { identitiesOf } from "../../../../helpers/changed-identities.js";
import { attributeMetricDelta } from "../../../../../src/features/check-engine/domain/results/metrics.js";
import { fingerprintObservation } from "../../../../../src/core/findings/attribution/fingerprint.js";
import type {
  ChangedEntity,
  Observation,
} from "../../../../../src/core/findings/types.js";

const entity: ChangedEntity = {
  kind: "function",
  name: "parseOrder",
  file: "src/parser.ts",
  startLine: 1,
  endLine: 8,
  identity: "function:src/parser.ts:parseOrder",
};

function metric(value: number): Observation {
  return {
    check: "complexity",
    rule: "cyclomatic-complexity",
    identity: entity.identity,
    severity: "error",
    message: "Complexity exceeds policy.",
    entity,
    metric: { name: "cyclomatic-complexity", value },
  };
}

describe("attributeMetricDelta", () => {
  it("stages a worsening metric on an exactly changed entity", () => {
    const finding = attributeMetricDelta(
      metric(25),
      metric(26),
      identitiesOf([entity]),
      {
        limit: 20,
        blockWorsening: true,
      },
    );

    expect(finding.attribution).toEqual({
      kind: "metric-delta",
      staged: true,
      evidence: [
        "baseline-value:25",
        "entity:function:src/parser.ts:parseOrder",
        "limit:20",
        "reason:worsening-above-limit",
        "target-value:26",
      ],
    });
    expect(finding.location).toEqual({ file: "src/parser.ts" });
  });

  it("does not stage an unchanged, decreased, or unrelated metric", () => {
    const policy = { limit: 20, blockWorsening: true } as const;
    expect(
      attributeMetricDelta(
        metric(25),
        metric(25),
        identitiesOf([entity]),
        policy,
      ).attribution.staged,
    ).toBe(false);
    expect(
      attributeMetricDelta(
        metric(25),
        metric(24),
        identitiesOf([entity]),
        policy,
      ).attribution.staged,
    ).toBe(false);
    expect(
      attributeMetricDelta(metric(25), metric(26), identitiesOf([]), policy)
        .attribution.staged,
    ).toBe(false);
  });

  it("stages a limit crossing and a target-only value above the limit", () => {
    const policy = { limit: 20, blockWorsening: true } as const;
    expect(
      attributeMetricDelta(
        metric(20),
        metric(21),
        identitiesOf([entity]),
        policy,
      ).attribution.evidence,
    ).toContain("reason:limit-crossing");
    expect(
      attributeMetricDelta(
        undefined,
        metric(21),
        identitiesOf([entity]),
        policy,
      ).attribution.evidence,
    ).toContain("reason:target-only-above-limit");
    expect(
      attributeMetricDelta(
        undefined,
        metric(20),
        identitiesOf([entity]),
        policy,
      ).attribution.staged,
    ).toBe(false);
  });

  it("does not stage already-over-limit worsening when policy permits it", () => {
    expect(
      attributeMetricDelta(metric(25), metric(26), identitiesOf([entity]), {
        limit: 20,
        blockWorsening: false,
      }).attribution.staged,
    ).toBe(false);
  });

  it("ignores a score whose own function did not change", () => {
    const wrongEntity = {
      ...entity,
      name: "someOtherFunction",
      identity: "function:src/parser.ts:someOtherFunction",
    };
    expect(
      attributeMetricDelta(
        metric(25),
        metric(26),
        identitiesOf([wrongEntity]),
        {
          limit: 20,
          blockWorsening: true,
        },
      ).attribution.staged,
    ).toBe(false);
  });

  it("requires the exact member-role identity when public entity fields match", () => {
    const changedGetter: ChangedEntity = {
      kind: "method",
      name: "value",
      file: "src/accessor.ts",
      startLine: 2,
      endLine: 2,
      identity:
        "method:src/accessor.ts:class=Accessor/member-scope=instance/member-role=get/method=value",
    };
    const setterObservation: Observation = {
      ...metric(26),
      identity:
        "method:src/accessor.ts:class=Accessor/member-scope=instance/member-role=set/method=value",
      entity: {
        kind: "method",
        name: "value",
        file: "src/accessor.ts",
      },
    };

    expect(
      attributeMetricDelta(
        undefined,
        setterObservation,
        identitiesOf([changedGetter]),
        {
          limit: 20,
          blockWorsening: true,
        },
      ).attribution.staged,
    ).toBe(false);
  });
});

it.each([
  ["cyclomatic-complexity", 59, 20, "Cyclomatic complexity 59 (limit 20)."],
  ["readability-complexity", 29, 15, "Readability complexity 29 (limit 15)."],
] as const)(
  "renders validated %s scores without changing observation IDs or leaking entity names",
  (name, value, limit, message) => {
    const target = { ...metric(value), rule: name, metric: { name, value } };
    const finding = attributeMetricDelta(
      undefined,
      target,
      identitiesOf([entity]),
      {
        limit,
        blockWorsening: true,
      },
    );
    expect(finding.message).toBe(message);
    expect(finding.id).toBe(fingerprintObservation(target));
    expect(finding.message).not.toContain(entity.name);
    expect(target.message).toBe("Complexity exceeds policy.");
  },
);

it("includes the baseline score when a metric worsens", () => {
  expect(
    attributeMetricDelta(metric(25), metric(59), identitiesOf([entity]), {
      limit: 20,
      blockWorsening: true,
    }).message,
  ).toBe("Cyclomatic complexity 59 (limit 20; baseline 25).");
});
