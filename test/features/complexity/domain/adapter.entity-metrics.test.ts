import { identitiesOf } from "../../../helpers/changed-identities.js";
import {
  sourceEntityName,
  syntaxIdentity,
} from "../../../helpers/source-identity.js";
import { describe, expect, it } from "vitest";
import { collectComplexityObservations } from "../../../helpers/complexity-observations.js";

import { collectChangedEntities } from "../../../../src/core/findings/attribution/entities.js";
import { attributeMetricDelta } from "../../../../src/features/check-engine/domain/results/metrics.js";

describe("collectComplexityObservations", () => {
  it.each(["\u2028", "\u2029", "\r"])(
    "finds a function after the line break %j, on the line Git gives it",
    async (lineBreak) => {
      const observations = await collectComplexityObservations(
        "src/value.js",
        `/* ${lineBreak.repeat(60)} */\nexport function pick(x) {\n  return x ? 1 : 2;\n}\n`,
      );
      expect(
        observations
          .filter(({ rule }) => rule === "cyclomatic-complexity")
          .map(({ location, metric }) => [
            metric?.value,
            location?.startLine,
            location?.endLine,
          ]),
      ).toEqual([[2, 2, 4]]);
    },
  );

  it("attributes object-property arrow metrics to the arrow instead of the enclosing function", async () => {
    const observations = await collectComplexityObservations(
      "src/adapter.ts",
      [
        "export function makeAdapter() {",
        "  return {",
        "    inspect: () => (ready ? true : false),",
        "    async collect() { return true; },",
        "  };",
        "}",
        "",
      ].join("\n"),
    );

    const metrics = observations
      .filter(({ rule }) => rule === "cyclomatic-complexity")
      .map(({ entity, metric }) => ({
        name: entity?.name,
        value: metric?.value,
      }));
    expect(metrics).toHaveLength(3);
    expect(metrics).toEqual(
      expect.arrayContaining([
        { name: sourceEntityName("makeAdapter"), value: 1 },
        { name: sourceEntityName("inspect"), value: 2 },
        { name: sourceEntityName("collect"), value: 1 },
      ]),
    );
  });

  it("attributes computed object methods without duplicating the enclosing function metric", async () => {
    const observations = await collectComplexityObservations(
      "src/readonly-map.ts",
      [
        "export function readonlyMap() {",
        "  return {",
        "    [Symbol.iterator]() { return [][Symbol.iterator](); },",
        "  };",
        "}",
        "",
      ].join("\n"),
    );

    expect(
      observations
        .filter(({ rule }) => rule === "cyclomatic-complexity")
        .map(({ entity, metric }) => ({
          name: entity?.name,
          value: metric?.value,
        })),
    ).toEqual(
      expect.arrayContaining([
        { name: sourceEntityName("readonlyMap"), value: 1 },
        { name: sourceEntityName("Symbol.iterator"), value: 1 },
      ]),
    );
  });

  it("retains real metrics for unresolved computed-property arrows", async () => {
    const observations = await collectComplexityObservations(
      "value.ts",
      'const key = "run"; export const value = { [key]: () => ready ? 1 : 0 };',
    );

    expect(
      observations
        .filter(({ rule }) => rule === "cyclomatic-complexity")
        .map(({ entity, identity, metric }) => ({
          name: entity?.name,
          identity,
          value: metric?.value,
        })),
    ).toContainEqual({
      name: "anonymous@1.1.0.1.0.1",
      identity: syntaxIdentity(
        "function:value.ts:variable=value/function=anonymous%401.1.0.1.0.1",
      ),
      value: 2,
    });
  });

  it.each([
    {
      property:
        "[key()]: async () => { if (a) { if (b) return 1; } return 0; }",
      outerCyclomatic: 1,
      outerReadability: 0,
    },
    {
      property:
        "[ready ? first : second]:\n async () => { if (a) { if (b) return 1; } return 0; }",
      outerCyclomatic: 2,
      outerReadability: 1,
    },
    {
      property:
        "[key()]: function () { if (a) { if (b) return 1; } return 0; }",
      outerCyclomatic: 1,
      outerReadability: 0,
    },
  ])(
    "keeps nested computed-property metrics separate: $property",
    async ({ property, outerCyclomatic, outerReadability }) => {
      const source = `function outer() { const routes = { ${property} }; }`;
      const observations = await collectComplexityObservations(
        "routes.tsx",
        source,
      );

      for (const [rule, outerValue] of [
        ["cyclomatic-complexity", outerCyclomatic],
        ["readability-complexity", outerReadability],
      ] as const) {
        const metrics = observations.filter(
          (observation) => observation.rule === rule,
        );
        expect(metrics).toHaveLength(2);
        expect(new Set(metrics.map(({ identity }) => identity)).size).toBe(2);
        expect(
          metrics.find(
            ({ entity }) => entity?.name === sourceEntityName("outer"),
          )?.metric?.value,
        ).toBe(outerValue);
        expect(
          metrics.find(({ entity }) => entity?.name.startsWith("anonymous@"))
            ?.metric?.value,
        ).toBe(3);
      }
    },
  );

  it("attributes computed-property worsening to the same inner entity across snapshots", async () => {
    const file = "routes.tsx";
    const baselineSource =
      "function outer() { const routes = { [key()]: async () => { return 0; } }; }";
    const targetSource =
      "\nfunction outer() { const routes = { [key()]: async () => { if (a) { if (b) return 1; } return 0; } }; }";
    const baseline = await collectComplexityObservations(file, baselineSource);
    const target = await collectComplexityObservations(file, targetSource);
    const changed = collectChangedEntities(targetSource, file, [
      { start: 2, end: 2 },
    ]);

    for (const rule of ["cyclomatic-complexity", "readability-complexity"]) {
      const previous = baseline.filter(
        (observation) => observation.rule === rule,
      );
      const current = target.filter((observation) => observation.rule === rule);
      expect(current.map(({ identity }) => identity)).toEqual(
        previous.map(({ identity }) => identity),
      );
      const staged = current.filter(
        (observation) =>
          attributeMetricDelta(
            previous.find(({ identity }) => identity === observation.identity),
            observation,
            identitiesOf(changed),
            { limit: 1, blockWorsening: true },
          ).attribution.staged,
      );
      expect(staged).toHaveLength(1);
      expect(staged[0]?.entity?.name).toMatch(/^anonymous@/u);
      expect(staged[0]?.metric?.value).toBe(3);
    }
  });

  it("attributes class-field initializer metrics to canonical field entities", async () => {
    const observations = await collectComplexityObservations(
      "src/stream.ts",
      [
        "export class BatchStream {",
        "  private current: Buffer<ArrayBufferLike> = Buffer.alloc(0);",
        "  private offset = 0;",
        "  private ended = false;",
        "}",
        "",
      ].join("\n"),
    );

    expect(
      observations
        .filter(({ rule }) => rule === "cyclomatic-complexity")
        .map(({ entity, metric }) => ({
          name: entity?.name,
          value: metric?.value,
        })),
    ).toEqual([
      { name: sourceEntityName("current"), value: 1 },
      { name: sourceEntityName("offset"), value: 1 },
      { name: sourceEntityName("ended"), value: 1 },
    ]);
  });

  it("uses canonical member and nested-function entity identities for both metrics", async () => {
    const observations = await collectComplexityObservations(
      "src/owners.ts",
      `class Worker { constructor() { if (ready) work(); } static get value() { return ready ? 1 : 0; } method() { const nested = () => { if (ready) work(); }; } }`,
    );

    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: "cyclomaticComplexity",
          entity: expect.objectContaining({
            kind: "method",
            name: "constructor",
          }),
          identity: expect.stringContaining("member-role=constructor"),
        }),
        expect.objectContaining({
          check: "readabilityComplexity",
          entity: expect.objectContaining({
            kind: "method",
            name: sourceEntityName("value"),
          }),
          identity: expect.stringContaining("member-role=get"),
        }),
        expect.objectContaining({
          check: "readabilityComplexity",
          entity: expect.objectContaining({
            kind: "function",
            name: sourceEntityName("nested"),
          }),
          identity: expect.stringContaining(
            `method=${sourceEntityName("method")}/function=${sourceEntityName("nested")}`,
          ),
        }),
      ]),
    );
    expect(observations.every(({ metric }) => metric !== undefined)).toBe(true);
  });

  it("fails closed when managed parsing cannot produce entity metrics", async () => {
    await expect(
      collectComplexityObservations("src/broken.ts", "function broken( {"),
    ).rejects.toThrow(SyntaxError);
  });

  it("maps callbacks and class-field arrows one-to-one without duplicate metric identities", async () => {
    const observations = await collectComplexityObservations(
      "src/callback.ts",
      "export function outer(xs: number[]) { return xs.map(x => x ? 1 : 0); } class Worker { task = () => ready ? work() : rest(); }",
    );

    for (const check of ["cyclomaticComplexity", "readabilityComplexity"]) {
      const metrics = observations.filter(
        (observation) => observation.check === check,
      );
      expect(new Set(metrics.map(({ identity }) => identity)).size).toBe(
        metrics.length,
      );
      expect(metrics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            identity: expect.stringMatching(/function=anonymous%40/u),
          }),
          expect.objectContaining({
            identity: expect.stringContaining(
              `member-role=field/function=${sourceEntityName("task")}`,
            ),
          }),
        ]),
      );
    }
  });

  it("attributes arrow functions stored in object properties", async () => {
    const observations = await collectComplexityObservations(
      "src/icons.jsx",
      "export const icons = { Play: (value) => value ? 1 : 0, Pause: (value) => value ?? 0 };",
    );

    for (const check of ["cyclomaticComplexity", "readabilityComplexity"]) {
      const properties = observations.filter(
        (observation) =>
          observation.check === check &&
          observation.entity?.kind === "function",
      );
      expect(properties).toHaveLength(2);
      expect(new Set(properties.map(({ identity }) => identity)).size).toBe(2);
    }
  });
});
